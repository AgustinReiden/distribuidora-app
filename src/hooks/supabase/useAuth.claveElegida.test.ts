/** Al elegir la clave, el perfil guardado en el teléfono deja de decir que falta: si no, recargar sin señal la pedía otra vez. */
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn() }))
vi.mock('./base', () => ({ supabase: {}, notifyError: vi.fn() }))
import { perfilGuardadoYaEligioClave } from './useAuth'

const CLAVE = 'distribuidora:ultimo-perfil'
const guardar = (extra: object) => localStorage.setItem(CLAVE, JSON.stringify({ id: 'yo', nombre: 'Pepe', rol: 'preventista', activo: true, clave_provisoria: true, ...extra }))
const guardado = () => JSON.parse(localStorage.getItem(CLAVE) ?? 'null') as { nombre: string; clave_provisoria: boolean } | null

beforeEach(() => localStorage.clear())

it('apaga la marca y deja el resto igual', () => {
  guardar({})
  perfilGuardadoYaEligioClave('yo')
  expect(guardado()).toMatchObject({ nombre: 'Pepe', rol: 'preventista', clave_provisoria: false })
})

it('no toca el perfil de otra persona que haya usado el teléfono', () => {
  guardar({ id: 'otra' })
  perfilGuardadoYaEligioClave('yo')
  expect(guardado()?.clave_provisoria).toBe(true)
})

it('sin perfil guardado no crea uno', () => {
  perfilGuardadoYaEligioClave('yo')
  expect(guardado()).toBeNull()
})
