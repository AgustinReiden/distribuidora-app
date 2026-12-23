import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

const {
  maybeSingleMock,
  unsubscribeMock,
  mockSupabase,
  queryClientClearMock,
  olvidarRutaMock,
  olvidarTodasLasRutasMock,
  limpiarCachesDeLecturaMock
} = vi.hoisted(() => {
  const maybeSingleMock = vi.fn()
  const unsubscribeMock = vi.fn()
  const queryClientClearMock = vi.fn()
  const olvidarRutaMock = vi.fn()
  const olvidarTodasLasRutasMock = vi.fn()
  const limpiarCachesDeLecturaMock = vi.fn().mockResolvedValue(undefined)

  return {
    maybeSingleMock,
    unsubscribeMock,
    queryClientClearMock,
    olvidarRutaMock,
    olvidarTodasLasRutasMock,
    limpiarCachesDeLecturaMock,
    mockSupabase: {
      auth: {
        getSession: vi.fn(),
        signInWithPassword: vi.fn(),
        signOut: vi.fn(),
        initialize: vi.fn(),
        refreshSession: vi.fn(),
        onAuthStateChange: vi.fn()
      },
      from: vi.fn()
    }
  }
})

vi.mock('./base', () => ({
  supabase: mockSupabase
}))

vi.mock('../../lib/queryClient', () => ({
  queryClient: { clear: queryClientClearMock }
}))

vi.mock('../../lib/rutaOfflineCache', () => ({
  olvidarRuta: olvidarRutaMock,
  olvidarTodasLasRutas: olvidarTodasLasRutasMock
}))

vi.mock('../../lib/offlineDb', () => ({
  limpiarCachesDeLectura: limpiarCachesDeLecturaMock,
  limpiarRastroDeSesion: vi.fn().mockResolvedValue(undefined), olvidarRastroDeOtrosUsuarios: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../../contexts/SucursalContext', () => ({
  SUCURSAL_STORAGE_KEY: 'distribuidora_sucursal_activa'
}))

import { AuthProvider, useAuth } from './useAuth'
import { supabase } from './base'
import { requestIdPersistente, guardarCobroSinConfirmar, leerCobroSinConfirmar } from '../../utils/requestIdPersistente'

const mockUser = {
  id: 'user-123',
  email: 'test@example.com'
}

const mockPerfil = {
  id: 'user-123',
  nombre: 'Usuario Test',
  email: 'test@example.com',
  rol: 'admin',
  zona: 'norte',
  activo: true
}

function createDeferred() {
  let resolve
  let reject

  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

function Wrapper({ children }) {
  return <AuthProvider>{children}</AuthProvider>
}

describe('useAuth', () => {
  let authCallback = null

  beforeEach(() => {
    vi.clearAllMocks()
    authCallback = null

    maybeSingleMock.mockResolvedValue({ data: null, error: null })

    supabase.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: maybeSingleMock
        })
      })
    }))

    supabase.auth.getSession.mockResolvedValue({ data: { session: null } })
    supabase.auth.signInWithPassword.mockResolvedValue({
      data: { user: mockUser, session: { user: mockUser } },
      error: null
    })
    supabase.auth.signOut.mockResolvedValue({ error: null })
    supabase.auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: new Error('refresh failed')
    })
    supabase.auth.onAuthStateChange.mockImplementation((callback) => {
      authCallback = callback
      return { data: { subscription: { unsubscribe: unsubscribeMock } } }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('deduplica login() y SIGNED_IN del mismo usuario sin hacer signOut', async () => {
    const perfilDeferred = createDeferred()
    maybeSingleMock.mockImplementationOnce(() => perfilDeferred.promise)

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    let loginPromise

    act(() => {
      loginPromise = result.current.login('test@example.com', 'secret')
    })

    act(() => {
      void authCallback?.('SIGNED_IN', { user: mockUser })
    })

    await waitFor(() => {
      expect(maybeSingleMock).toHaveBeenCalledTimes(1)
      expect(result.current.loading).toBe(true)
    })

    perfilDeferred.resolve({ data: mockPerfil, error: null })

    await act(async () => {
      await loginPromise
    })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.user?.email).toBe(mockUser.email)
      expect(result.current.perfil?.id).toBe(mockPerfil.id)
    })

    expect(supabase.auth.signOut).not.toHaveBeenCalled()
  })

  it('procesa onAuthStateChange fuera del callback para evitar bloqueos de Supabase', async () => {
    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    const callbackResult = authCallback?.('SIGNED_IN', { user: mockUser })

    expect(callbackResult).toBeUndefined()
    expect(maybeSingleMock).toHaveBeenCalledTimes(0)

    await waitFor(() => {
      expect(maybeSingleMock).toHaveBeenCalledTimes(1)
      expect(result.current.user?.id).toBe(mockUser.id)
      expect(result.current.perfil?.id).toBe(mockPerfil.id)
    })
  })

  it('mantiene loading=true durante bootstrap hasta que termina el perfil', async () => {
    const perfilDeferred = createDeferred()

    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockImplementationOnce(() => perfilDeferred.promise)

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(maybeSingleMock).toHaveBeenCalledTimes(1)
    })

    expect(result.current.loading).toBe(true)

    perfilDeferred.resolve({ data: mockPerfil, error: null })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.user?.id).toBe(mockUser.id)
      expect(result.current.perfil?.id).toBe(mockPerfil.id)
    })
  })

  it('sale a login limpio si getSession expira durante bootstrap', async () => {
    vi.useFakeTimers()
    supabase.auth.getSession.mockImplementation(() => new Promise(() => {}))

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    expect(result.current.loading).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15001)
    })

    expect(result.current.loading).toBe(false)
    expect(result.current.user).toBeNull()
    expect(result.current.perfil).toBeNull()
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  /**
   * ARRANQUE SIN SEÑAL. Antes, abrir la PWA sin red cerraba la sesión: el token
   * guardado era válido, pero `fetchPerfil` no llegaba, el refresh tampoco, y
   * el bootstrap terminaba en signOut — se descartaba un token bueno por no
   * poder leer una fila. El preventista quedaba en el login, sin señal para
   * volver a entrar y con `MainApp` sin montar, o sea sin nada de la
   * infraestructura offline que existe justamente para ese momento.
   *
   * Un timeout no es una respuesta: el servidor no dijo que no, no dijo nada.
   */
  it('sin señal mantiene la sesión y el último perfil conocido', async () => {
    localStorage.setItem('distribuidora:ultimo-perfil', JSON.stringify(mockPerfil))
    vi.useFakeTimers()
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockImplementation(() => new Promise(() => {}))

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    expect(result.current.loading).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15001)
    })

    expect(result.current.loading).toBe(false)
    expect(result.current.user?.id).toBe(mockUser.id)
    expect(result.current.perfil?.id).toBe(mockPerfil.id)
    // Ni se intenta renovar el token (no hay a quién preguntarle) ni se lo tira.
    expect(supabase.auth.refreshSession).not.toHaveBeenCalled()
    expect(supabase.auth.signOut).not.toHaveBeenCalled()
  })

  it('sin señal y sin perfil cacheado tampoco descarta el token', async () => {
    vi.useFakeTimers()
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockImplementation(() => new Promise(() => {}))

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15001)
    })

    expect(result.current.loading).toBe(false)
    expect(result.current.perfil).toBeNull()
    // Sin perfil no se puede entrar, pero la sesión sigue viva: al volver la
    // red se rehidrata sola, sin pedirle la contraseña a nadie.
    expect(result.current.user?.id).toBe(mockUser.id)
    expect(supabase.auth.signOut).not.toHaveBeenCalled()
  })

  it('al volver la red rehidrata el perfil que venía del caché', async () => {
    localStorage.setItem('distribuidora:ultimo-perfil', JSON.stringify({ ...mockPerfil, rol: 'preventista' }))
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    // Primero sin red; después del evento 'online', el servidor contesta.
    maybeSingleMock.mockRejectedValueOnce(new Error('TypeError: Failed to fetch'))

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.perfil?.rol).toBe('preventista')
    })

    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })

    act(() => {
      window.dispatchEvent(new Event('online'))
    })

    await waitFor(() => {
      expect(result.current.perfil?.rol).toBe('admin')
    })
  })

  /**
   * La contracara: acá el servidor SÍ contestó, y contestó que ese usuario no
   * tiene perfil. Eso no es una sesión que se pueda usar, y el refresh es el
   * último intento antes de mandar a login. Si el refresh también falla, se
   * limpia — a diferencia del caso sin red, que es el test de arriba.
   */
  it('sale a login limpio si el servidor dice que no hay perfil y el refresh falla', async () => {
    vi.useFakeTimers()
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: null, error: null })
    supabase.auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: new Error('refresh failed')
    })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15001)
    })

    expect(result.current.loading).toBe(false)
    expect(result.current.user).toBeNull()
    expect(result.current.perfil).toBeNull()
    expect(supabase.auth.refreshSession).toHaveBeenCalledTimes(1)
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('refresca la sesion expirada y entra si el refresh recupera perfil', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: mockPerfil, error: null })
    supabase.auth.refreshSession.mockResolvedValue({
      data: { session: { user: mockUser } },
      error: null
    })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.user?.id).toBe(mockUser.id)
      expect(result.current.perfil?.id).toBe(mockPerfil.id)
    })

    expect(supabase.auth.refreshSession).toHaveBeenCalledTimes(1)
    expect(supabase.auth.signOut).not.toHaveBeenCalled()
  })

  // El servidor contestó (data: null = no hay perfil) y el refresh no lo
  // arregló: acá sí corresponde limpiar. Ver el test de arranque sin señal para
  // el caso en que la respuesta nunca llega.
  it('limpia la sesion cuando el refresh falla', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: null, error: null })
    supabase.auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: new Error('expired')
    })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.user).toBeNull()
      expect(result.current.perfil).toBeNull()
    })

    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('logout limpia el estado local aunque falle el signOut remoto', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })
    supabase.auth.signOut.mockRejectedValueOnce(new Error('network error'))

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
      expect(result.current.user?.id).toBe(mockUser.id)
      expect(result.current.perfil?.id).toBe(mockPerfil.id)
    })

    await act(async () => {
      await result.current.logout()
    })

    expect(result.current.user).toBeNull()
    expect(result.current.perfil).toBeNull()
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('logout limpia la ruta offline, el cache de TanStack Query y los caches de lectura', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })
    localStorage.setItem('distribuidora_sucursal_activa', '2')

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.user?.id).toBe(mockUser.id)
    })

    await act(async () => {
      await result.current.logout()
    })

    expect(olvidarRutaMock).toHaveBeenCalledWith(2, mockUser.id)
    expect(olvidarTodasLasRutasMock).toHaveBeenCalled()
    expect(queryClientClearMock).toHaveBeenCalled()
    expect(limpiarCachesDeLecturaMock).toHaveBeenCalled()
  })

  // #1410: las claves de reintento de los cobros son de cada usuario. Sin usuario
  // fijado no se guardan en el dispositivo y una recarga las pierde.
  it('con sesión, las claves de los cobros se guardan para ese usuario', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
    await waitFor(() => {
      expect(result.current.user?.id).toBe(mockUser.id)
    })

    const clave = requestIdPersistente('fifo|303|general|2026-11-04||5000|efectivo|')

    expect(localStorage.getItem(`distribuidora:cobro-request-ids:${mockUser.id}`)).toContain(clave)
  })

  it('el logout borra las claves y los cobros sin confirmar del que sale (#1410)', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })
    await waitFor(() => {
      expect(result.current.user?.id).toBe(mockUser.id)
    })
    requestIdPersistente('fifo|303|general|2026-11-04||5000|efectivo|')
    guardarCobroSinConfirmar({
      pedidoId: '4625', fechaPago: '2026-11-04', pagos: [{ formaPago: 'efectivo', monto: 5000 }],
      clientRequestId: '11111111-1111-4111-8111-111111111111', pagadoAntes: 0,
    })

    await act(async () => {
      await result.current.logout()
    })

    expect(localStorage.getItem(`distribuidora:cobro-request-ids:${mockUser.id}`)).toBeNull()
    expect(localStorage.getItem(`distribuidora:cobros-sin-confirmar:${mockUser.id}`)).toBeNull()
    expect(leerCobroSinConfirmar('4625')).toBeNull()
  })

  it('el evento SIGNED_OUT tambien limpia los datos locales', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.user?.id).toBe(mockUser.id)
    })

    act(() => {
      void authCallback?.('SIGNED_OUT', null)
    })

    await waitFor(() => {
      expect(result.current.user).toBeNull()
    })

    expect(olvidarTodasLasRutasMock).toHaveBeenCalled()
    expect(queryClientClearMock).toHaveBeenCalled()
    expect(limpiarCachesDeLecturaMock).toHaveBeenCalled()
  })

  /**
   * El cierre por inactividad cuenta USO REAL. Antes era un unico setTimeout
   * de 8 h: en el iPhone, con la app agregada al inicio, iOS la suspende al
   * cerrarla y el timeout queda pendiente; al abrirla a la manana siguiente
   * estaba vencido y deslogueaba en el acto. La usuaria lo reportaba como
   * "cada cierto tiempo se me cierra la sesion sola".
   */
  describe('cierre por inactividad', () => {
    const OCHO_HORAS = 8 * 60 * 60 * 1000
    const UN_MINUTO = 60 * 1000

    async function montarConSesion() {
      supabase.auth.getSession.mockResolvedValue({ data: { session: { user: mockUser } } })
      maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })

      const utils = renderHook(() => useAuth(), { wrapper: Wrapper })
      await waitFor(() => {
        expect(utils.result.current.user?.id).toBe(mockUser.id)
      })
      return utils
    }

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible'
      })
    })

    it('cierra la sesion tras 8 h de uso real sin actividad', async () => {
      const { result } = await montarConSesion()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(OCHO_HORAS)
      })

      expect(result.current.user).toBeNull()
    })

    it('no cierra la sesion por las horas que el telefono tuvo la app suspendida', async () => {
      const { result } = await montarConSesion()

      // iOS congela los timers: el reloj de pared salta 9 h y recien ahi corre
      // el primer tick. Ese salto no es uso, no tiene que contar.
      await act(async () => {
        vi.setSystemTime(Date.now() + 9 * 60 * 60 * 1000)
        await vi.advanceTimersByTimeAsync(UN_MINUTO)
      })

      expect(result.current.user?.id).toBe(mockUser.id)
    })

    it('no acumula inactividad con la app en segundo plano', async () => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden'
      })

      const { result } = await montarConSesion()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(OCHO_HORAS)
      })

      expect(result.current.user?.id).toBe(mockUser.id)
    })

    it('usar la app reinicia el contador', async () => {
      const { result } = await montarConSesion()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(OCHO_HORAS - UN_MINUTO * 2)
      })
      expect(result.current.user?.id).toBe(mockUser.id)

      act(() => {
        window.dispatchEvent(new Event('click'))
      })

      // Sin el reinicio, estos minutos alcanzaban para pasar las 8 h.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(UN_MINUTO * 5)
      })

      expect(result.current.user?.id).toBe(mockUser.id)
    })
  })

  it('el logout olvida el perfil cacheado', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { user: mockUser } }
    })
    maybeSingleMock.mockResolvedValue({ data: mockPerfil, error: null })

    const { result } = renderHook(() => useAuth(), { wrapper: Wrapper })

    await waitFor(() => {
      expect(result.current.perfil?.id).toBe(mockPerfil.id)
    })
    expect(localStorage.getItem('distribuidora:ultimo-perfil')).not.toBeNull()

    await act(async () => {
      await result.current.logout()
    })

    // En un teléfono compartido, el que entra después no tiene por qué
    // arrancar con el rol del anterior.
    expect(localStorage.getItem('distribuidora:ultimo-perfil')).toBeNull()
  })

  it('libera la suscripcion al desmontar', () => {
    const { unmount } = renderHook(() => useAuth(), { wrapper: Wrapper })

    unmount()

    expect(unsubscribeMock).toHaveBeenCalled()
  })
})
