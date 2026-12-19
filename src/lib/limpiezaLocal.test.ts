/**
 * Higiene de datos al cerrar sesión: qué se borra del teléfono y qué NO.
 *
 * Se borran las sucursales cacheadas para arrancar sin red (con un cierre por
 * cuenta propia), las operaciones ya sincronizadas del usuario que se va y el log
 * de eventos de la cola. Nunca se borra una operación que todavía tiene que subir.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { limpiarDatosSensiblesLocales } from './limpiezaLocal'
import { db, queueOperation, markAsCompleted, markAsFailed, clearAllData } from './offlineDb'
import { SUCURSALES_CACHEADAS_STORAGE_KEY } from './sucursalStorageKey'

const payload = { clienteId: '9', total: 100 }

async function cacheDeSucursales() {
  localStorage.setItem(SUCURSALES_CACHEADAS_STORAGE_KEY, JSON.stringify({ userId: 'user-A', sucursales: [] }))
}

async function esperarLimpieza(): Promise<void> {
  // La limpieza de Dexie no se espera desde `limpiarDatosSensiblesLocales`.
  await new Promise(r => setTimeout(r, 50))
}

describe('limpiarDatosSensiblesLocales: lo que queda en el teléfono', () => {
  beforeEach(async () => {
    localStorage.clear()
    await clearAllData()
  })

  it('un cierre por cuenta propia borra las sucursales cacheadas', async () => {
    await cacheDeSucursales()
    limpiarDatosSensiblesLocales('user-A')
    expect(localStorage.getItem(SUCURSALES_CACHEADAS_STORAGE_KEY)).toBeNull()
  })

  it('un cierre forzado las conserva: casi siempre es el mismo usuario que vuelve sin señal', async () => {
    await cacheDeSucursales()
    limpiarDatosSensiblesLocales('user-A', { conservarClavesDeReintento: true })
    expect(localStorage.getItem(SUCURSALES_CACHEADAS_STORAGE_KEY)).not.toBeNull()
  })

  it('borra lo ya sincronizado del usuario y el log, y deja intacto lo que falta subir', async () => {
    const hecha = await queueOperation('CREATE_PEDIDO', payload, 'user-A', 5, 1)
    await markAsCompleted(hecha)
    const pendiente = await queueOperation('CREATE_PEDIDO', payload, 'user-A', 5, 1)
    const fallida = await queueOperation('CREATE_PEDIDO', payload, 'user-A', 5, 1)
    await markAsFailed(fallida, 'rechazo', { terminal: true })

    limpiarDatosSensiblesLocales('user-A')
    await esperarLimpieza()

    expect(await db.pendingOperations.get(hecha)).toBeUndefined()
    expect(await db.syncEvents.count()).toBe(0)
    expect((await db.pendingOperations.get(pendiente))!.payload).toEqual(payload)
    expect((await db.pendingOperations.get(fallida))!.status).toBe('failed')
  })

  it('un cierre forzado también deja la cola que falta subir', async () => {
    const pendiente = await queueOperation('CREATE_PEDIDO', payload, 'user-A', 5, 1)

    limpiarDatosSensiblesLocales('user-A', { conservarClavesDeReintento: true })
    await esperarLimpieza()

    expect((await db.pendingOperations.get(pendiente))!.status).toBe('pending')
  })
})
