/** Un aviso con un botón («Deshacer»). */
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, renderHook, screen } from '@testing-library/react'
import { NotificationProvider, useNotification } from './NotificationContext'

const montar = () => renderHook(() => useNotification(), { wrapper: NotificationProvider }).result

describe('aviso con acción', () => {
  it('muestra el botón, al tocarlo hace lo suyo una vez y el aviso se va', () => {
    const alTocar = vi.fn()
    const api = montar()
    act(() => { api.current.success('Marcada', { accion: { texto: 'Deshacer', alTocar } }) })
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(alTocar).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('un aviso igual que otro que ya está lleva la acción del último', () => {
    const primera = vi.fn()
    const segunda = vi.fn()
    const api = montar()
    act(() => { api.current.success('Marcada', { accion: { texto: 'Deshacer', alTocar: primera } }) })
    act(() => { api.current.success('Marcada', { accion: { texto: 'Deshacer', alTocar: segunda } }) })
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(primera).not.toHaveBeenCalled()
    expect(segunda).toHaveBeenCalledTimes(1)
  })

  it('sin acción no hay más botón que el de cerrar, y devuelve con qué sacarlo', () => {
    const api = montar()
    let id = 0
    act(() => { id = api.current.success('Listo') })
    expect(screen.getAllByRole('button')).toHaveLength(1)
    act(() => { api.current.removeToast(id) })
    expect(screen.queryByRole('status')).toBeNull()
  })
})
