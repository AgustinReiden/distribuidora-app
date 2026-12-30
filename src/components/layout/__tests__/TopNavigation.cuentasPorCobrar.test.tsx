/** «Cuentas por Cobrar» está en el menú del encargado (decisión del dueño, 29/12/2026). */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { PerfilDB, RolUsuario } from '../../../types'

let roles: RolUsuario[] = []
vi.mock('../../../contexts/AuthDataContext', () => ({ useAuthData: () => ({ rolesEfectivos: roles }) }))
vi.mock('../../../contexts/ThemeContext', () => ({ useTheme: () => ({ darkMode: false, toggleDarkMode: vi.fn() }) }))
vi.mock('../DbNotificationBell', () => ({ default: () => <div /> }))
vi.mock('../SucursalSelector', () => ({ default: () => <div /> }))
vi.mock('../../perfil/VincularTelegramButton', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useActualizacionDisponible', () => ({ BUILD_ACTUAL: 'abc' }))

import TopNavigation from '../TopNavigation'

const enElMenu = (rol: RolUsuario) => {
  roles = [rol]
  render(<MemoryRouter><TopNavigation perfil={{ id: 'u-1', nombre: 'Ana', rol } as unknown as PerfilDB} onLogout={vi.fn()} /></MemoryRouter>)
  return screen.queryAllByText('Cuentas por Cobrar').length > 0
}

describe('TopNavigation · Cuentas por Cobrar', () => {
  it('el encargado la tiene', () => { expect(enElMenu('encargado')).toBe(true) })
  it.each<RolUsuario>(['preventista', 'transportista', 'deposito'])('%s no', (rol) => { expect(enElMenu(rol)).toBe(false) })
})
