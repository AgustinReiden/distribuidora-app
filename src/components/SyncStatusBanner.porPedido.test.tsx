/**
 * Los pedidos rechazados, de a uno (02-2 de la auditoría del 22/12/2026, parte a).
 *
 * El cartel decía «Crear pedido» y el motivo, sin cliente, total ni productos, y
 * «Reintentar» y «Eliminar» eran para todos juntos. Con dos rechazados no había forma de
 * saber cuál era de quién, ni de borrar uno sin perder el otro.
 *
 * Con la cola real (IndexedDB en memoria). Los nombres y montos son inventados.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SyncStatusBanner } from './SyncStatusBanner'
import { clearAllData, db, markAsFailed, queueOperation } from '../lib/offlineDb'

vi.mock('../contexts/SucursalContext', () => ({
  useSucursal: () => ({ userId: 'ana', currentSucursalId: 1 }),
}))

const MOTIVO_KIOSCO = 'El producto "Cola 2,25" está desactivado'
const MOTIVO_ALMACEN = 'El total enviado no coincide'

type Marcas = Parameters<typeof markAsFailed>[2]

async function rechazado(payload: Record<string, unknown>, motivo: string, marcas: Marcas = {}): Promise<number> {
  const id = await queueOperation('CREATE_PEDIDO', payload, 'ana', 5, 1)
  await markAsFailed(id, motivo, { terminal: true, ...marcas })
  return id
}

const pedidoDelKiosco = {
  clienteId: 5, clienteNombre: 'Kiosco Rosa', total: 8000, tipoFactura: 'ZZ',
  items: [
    { productoId: '1', nombre: 'Cola 2,25', cantidad: 4, precioUnitario: 1500 },
    { productoId: '2', nombre: 'Yerba 500', cantidad: 2, precioUnitario: 1000 },
  ],
}
const pedidoDelAlmacen = {
  clienteId: 6, clienteNombre: 'Almacén Luna', total: 12500, tipoFactura: 'ZZ',
  items: [{ productoId: '3', nombre: 'Harina 1 kg', cantidad: 10, precioUnitario: 1250 }],
}

beforeEach(async () => { await clearAllData() })

/** Muestra el cartel con sus detalles abiertos. */
async function verDetalles(onRetrySync?: () => void) {
  const user = userEvent.setup()
  render(<SyncStatusBanner pollInterval={600_000} onRetrySync={onRetrySync} />)
  await user.click(await screen.findByRole('button', { name: 'Expandir detalles' }))
  return user
}

/** El renglón del pedido, encontrado por su motivo. */
const renglon = (motivo: string): HTMLElement =>
  screen.getAllByRole('listitem').find(li => li.textContent?.includes(motivo)) as HTMLElement

describe('02-2 — cada rechazado se entiende y se resuelve de a uno', () => {
  it('cada uno muestra su cliente, su total, sus productos y su motivo', async () => {
    await rechazado(pedidoDelKiosco, MOTIVO_KIOSCO)
    await rechazado(pedidoDelAlmacen, MOTIVO_ALMACEN)
    await verDetalles()

    const kiosco = renglon(MOTIVO_KIOSCO)
    expect(kiosco).toHaveTextContent('Kiosco Rosa')
    expect(kiosco).toHaveTextContent(/\$\s*8\.000/)
    expect(kiosco).toHaveTextContent(/4[^\d]*Cola 2,25|Cola 2,25[^\d]*4/)
    expect(kiosco).toHaveTextContent(/2[^\d]*Yerba 500|Yerba 500[^\d]*2/)
    expect(kiosco).not.toHaveTextContent('Almacén Luna')

    const almacen = renglon(MOTIVO_ALMACEN)
    expect(almacen).toHaveTextContent('Almacén Luna')
    expect(almacen).toHaveTextContent(/\$\s*12\.500/)
    expect(almacen).toHaveTextContent('Harina 1 kg')
  })

  it('borrar uno pide confirmación, borra ése y deja el otro', async () => {
    const idKiosco = await rechazado(pedidoDelKiosco, MOTIVO_KIOSCO)
    const idAlmacen = await rechazado(pedidoDelAlmacen, MOTIVO_ALMACEN)
    const user = await verDetalles()

    await user.click(within(renglon(MOTIVO_KIOSCO)).getByRole('button', { name: /eliminar|borrar/i }))
    const dialogo = await screen.findByRole('dialog')
    expect(await db.pendingOperations.count()).toBe(2)
    await user.click(within(dialogo).getByRole('button', { name: 'Confirmar' }))

    await waitFor(async () => expect(await db.pendingOperations.get(idKiosco)).toBeUndefined())
    expect((await db.pendingOperations.get(idAlmacen))?.status).toBe('failed')
    // Como al borrar todas: queda una copia por si fue un error.
    const rastro = (await db.syncEvents.toArray()).filter(e => e.type === 'operation_discarded')
    expect(rastro.map(e => e.operationId)).toEqual([idKiosco])
  })

  it('reintentar uno lo devuelve a la cola y deja el otro como estaba', async () => {
    const idKiosco = await rechazado(pedidoDelKiosco, MOTIVO_KIOSCO)
    const idAlmacen = await rechazado(pedidoDelAlmacen, MOTIVO_ALMACEN)
    const alReintentar = vi.fn()
    const user = await verDetalles(alReintentar)

    await user.click(within(renglon(MOTIVO_KIOSCO)).getByRole('button', { name: /reintentar/i }))

    await waitFor(async () => expect((await db.pendingOperations.get(idKiosco))?.status).toBe('pending'))
    expect((await db.pendingOperations.get(idKiosco))?.retryCount).toBe(0)
    const almacen = await db.pendingOperations.get(idAlmacen)
    expect(almacen?.status).toBe('failed')
    expect(almacen?.lastError).toBe(MOTIVO_ALMACEN)
    await waitFor(() => expect(alReintentar).toHaveBeenCalledTimes(1))
  })

  it('con más de diez rechazados, se ven todos', async () => {
    for (let i = 1; i <= 12; i++) {
      await rechazado({ ...pedidoDelKiosco, clienteNombre: `Cliente ${i}` }, `Motivo ${i}`)
    }
    await verDetalles()

    await waitFor(() => expect(screen.getAllByRole('listitem').filter(li => /Motivo \d+/.test(li.textContent ?? ''))).toHaveLength(12))
  })

  it('un vale blanco dice que es un vale blanco, no «$ 0»', async () => {
    await rechazado({ ...pedidoDelKiosco, clienteNombre: 'Empresa propia', total: 0, tipoFactura: 'VB' }, MOTIVO_KIOSCO)
    await verDetalles()

    const vale = renglon(MOTIVO_KIOSCO)
    expect(vale).toHaveTextContent('Empresa propia')
    expect(vale).toHaveTextContent(/vale blanco/i)
    expect(vale).not.toHaveTextContent(/\$\s*0(,00)?(?!\d)/)
  })
})

describe('lo que hoy anda y tiene que seguir', () => {
  it('siguen «Sincronizar sin el regalo» y «Sincronizar sin los combos», cada uno en su pedido', async () => {
    await rechazado({ ...pedidoDelKiosco, items: [...pedidoDelKiosco.items, { productoId: '9', nombre: 'Vaso', cantidad: 1, precioUnitario: 0, esBonificacion: true }] },
      'El regalo ya no corresponde', { rechazoRegalo: true })
    await rechazado(pedidoDelAlmacen, 'El combo ya no corresponde', { rechazoCombo: true })
    await verDetalles()

    const regalo = renglon('El regalo ya no corresponde')
    const combo = renglon('El combo ya no corresponde')
    expect(within(regalo).getByRole('button', { name: 'Sincronizar sin el regalo' })).toBeVisible()
    expect(within(regalo).queryByRole('button', { name: 'Sincronizar sin los combos' })).toBeNull()
    expect(within(combo).getByRole('button', { name: 'Sincronizar sin los combos' })).toBeVisible()
    expect(within(combo).queryByRole('button', { name: 'Sincronizar sin el regalo' })).toBeNull()
  })
})

describe('lo que encontró la revisión del PR', () => {
  async function confirmacionDeEliminar(motivo: string): Promise<HTMLElement> {
    const user = await verDetalles()
    await user.click(within(renglon(motivo)).getByRole('button', { name: /eliminar/i }))
    return screen.findByRole('dialog')
  }

  it('con dos del mismo cliente, la confirmación de eliminar dice el total del que se borra', async () => {
    await rechazado(pedidoDelKiosco, MOTIVO_KIOSCO)
    await rechazado({ ...pedidoDelAlmacen, clienteNombre: 'Kiosco Rosa' }, MOTIVO_ALMACEN)

    const dialogo = await confirmacionDeEliminar(MOTIVO_ALMACEN)

    expect(dialogo).toHaveTextContent('Kiosco Rosa')
    expect(dialogo).toHaveTextContent(/\$\s*12\.500/)
    expect(dialogo).not.toHaveTextContent(/8\.000/)
  })

  it('la de un vale blanco dice que es un vale blanco, no un importe', async () => {
    await rechazado({ ...pedidoDelKiosco, total: 0, tipoFactura: 'VB' }, MOTIVO_KIOSCO)

    const dialogo = await confirmacionDeEliminar(MOTIVO_KIOSCO)

    expect(dialogo).toHaveTextContent(/vale blanco/i)
    expect(dialogo).not.toHaveTextContent(/\$/)
  })
})
