/**
 * 02-5 de la auditoría del 22/12/2026: qué dice la pantalla de ingreso cuando no se
 * puede entrar.
 *
 * Todo decía «Email o contraseña incorrectos», también sin señal: el preventista
 * probaba claves, la cambiaba o llamaba a la oficina por un problema de conexión. Con el
 * supabase-js real, porque el error que llega a la pantalla lo arma la librería.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CLAVE_SESION, instalarRed, limpiarRed, perfilDe, type Red, type Respuesta } from '../../test/redDeSupabase'

const CLAVE_MALA = 'Email o contraseña incorrectos'

let red: Red

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  limpiarRed()
})

const rechazo = (status: number, codigo: string, msg: string): Respuesta =>
  ({ status, body: { code: codigo, error_code: codigo, msg } })

/** Intenta ingresar y devuelve lo que dice la pantalla. */
async function loQueDiceAlIngresar(): Promise<string> {
  const { useAuth, AuthProvider } = await import('../../hooks/supabase/useAuth')
  const { default: LoginScreen } = await import('./LoginScreen')
  const Ingreso = () => (useAuth().loading ? null : <LoginScreen />)
  render(<AuthProvider><Ingreso /></AuthProvider>)

  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'ana@ejemplo.test' } })
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'una-clave' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ingresar' }))
  const dicho = await waitFor(() => {
    // El motivo va en el recuadro del error; el del desactivado puede venir en el de «por qué se cerró».
    const caja = screen.queryByRole('alert') ?? screen.queryByRole('status')
    if (!caja?.textContent) throw new Error('Todavía no dice nada')
    return caja.textContent
  })
  return dicho
}

describe('02-5 — cada motivo dice lo suyo', () => {
  it.each([
    ['Chrome', 'Failed to fetch'],
    ['iPhone', 'Load failed'],
  ])('sin conexión (%s): habla de la conexión, no de la contraseña', async (_navegador, mensaje) => {
    red.ingreso = () => { throw new TypeError(mensaje) }

    const dice = await loQueDiceAlIngresar()

    expect(dice).toMatch(/conexi[oó]n|se[nñ]al|internet/i)
    expect(dice).not.toMatch(/contraseña/i)
  })

  it('el servidor caído (502): no culpa a la contraseña', async () => {
    red.ingreso = () => ({ status: 502, body: { message: 'Bad gateway' } })

    const dice = await loQueDiceAlIngresar()

    expect(dice).toMatch(/conexi[oó]n|se[nñ]al|servidor/i)
    expect(dice).not.toMatch(/contraseña/i)
  })

  it('demasiados intentos: pide esperar', async () => {
    red.ingreso = () => rechazo(429, 'over_request_rate_limit', 'Request rate limit reached')

    const dice = await loQueDiceAlIngresar()

    expect(dice).toMatch(/intentos/i)
    expect(dice).toMatch(/esper/i)
    expect(dice).not.toContain(CLAVE_MALA)
  })

  it('usuario desactivado que el servidor no deja ingresar: dice que está desactivado', async () => {
    red.ingreso = () => rechazo(400, 'user_banned', 'User is banned')

    const dice = await loQueDiceAlIngresar()

    expect(dice).toMatch(/desactivad/i)
    expect(dice).not.toContain(CLAVE_MALA)
  })
})

describe('lo que hoy anda y tiene que seguir', () => {
  it('con la contraseña mal, dice «Email o contraseña incorrectos» y no guarda ninguna sesión', async () => {
    red.ingreso = () => rechazo(400, 'invalid_credentials', 'Invalid login credentials')

    expect(await loQueDiceAlIngresar()).toBe(CLAVE_MALA)
    expect(localStorage.getItem(CLAVE_SESION)).toBeNull()
  })

  it('con la contraseña bien pero el perfil desactivado, dice que está desactivado', async () => {
    red.perfiles.ana = perfilDe('ana', { activo: false })

    expect(await loQueDiceAlIngresar()).toMatch(/desactivad/i)
  })
})
