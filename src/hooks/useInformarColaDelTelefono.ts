/**
 * Con señal, le informa al servidor los pedidos que este teléfono tiene sin mandar o rechazados.
 *
 * Mira la cola directo en IndexedDB (`liveQuery`), no el estado de `useOfflineSync`: ése es sólo de la
 * sucursal activa y no trae los rechazados. Es silencioso: si falla se reintenta, y el preventista ya ve su
 * cola en el banner.
 */
import { useEffect } from 'react'
import { liveQuery } from 'dexie'
import { supabase } from '../lib/supabase'
import { getPedidosEnElTelefono, type PendingOperation } from '../lib/offlineDb'
import { colasParaInformar, esperaParaInformar, tocaInformar, type ColaSinEnviar, type UltimoInforme } from '../utils/colaDelTelefono'
import { errorDeSupabase } from '../utils/errorDeSupabase'
import { idDeInstalacion } from '../utils/idempotencia'
import { logger } from '../utils/logger'

const CADA_CUANTO_SE_MIRA_MS = 5 * 60_000
/** Si el servidor dice que no (una sucursal ajena, o una base sin la función), insistir no cambia nada. */
const ESPERA_TRAS_UN_NO_MS = 30 * 60_000

/**
 * Lo único que queda guardado es que la oficina tiene algo de este teléfono, para apagarlo al reabrir la app o
 * desde otra pestaña. Lo que se informó son datos de clientes y no se deja una copia al cerrar sesión.
 */
const claveDe = (userId: string): string => `distribuidora:cola-informada:${userId}`
const ALGO: ColaSinEnviar[] = [{ sucursal_id: 0, pedidos: [] }]

function hayAlgoInformado(userId: string): boolean {
  try {
    return localStorage.getItem(claveDe(userId)) !== null
  } catch {
    return false
  }
}

function anotarSiHay(userId: string, hay: boolean): void {
  try {
    if (hay) localStorage.setItem(claveDe(userId), '1')
    else localStorage.removeItem(claveDe(userId))
  } catch {
    // Sin storage se vuelve a informar lo mismo, que no suena de nuevo.
  }
}

export function useInformarColaDelTelefono(
  { userId, isOnline }: { userId: string | null; isOnline: boolean },
): void {
  useEffect(() => {
    if (!userId || !isOnline) return
    const desde = Date.now()
    let operaciones: PendingOperation[] | null = null
    let informado: UltimoInforme | null = null
    let noAntesDe = 0
    let informando = false
    let vivo = true
    let timer: ReturnType<typeof setTimeout> | undefined

    /** Lo que hay que informar ahora, o `null`. Un renglón roto de la cola no puede tirar la app. */
    const pendiente = (): { colas: ColaSinEnviar[]; anterior: UltimoInforme | null } | null => {
      if (!vivo || informando || operaciones === null || Date.now() < noAntesDe) return null
      try {
        const anterior = !informado?.colas.length && hayAlgoInformado(userId) ? { colas: ALGO, informadoAt: new Date() } : informado
        // También las de una sucursal que ya no es suya: esos pedidos no los puede mandar, y esa oficina los ve.
        const colas = colasParaInformar(operaciones, userId)
        return tocaInformar(anterior, colas, new Date()) ? { colas, anterior } : null
      } catch (err) {
        logger.warn('[useInformarColaDelTelefono] No se pudo armar la cola:', err)
        return null
      }
    }
    const informar = async (): Promise<void> => {
      const colas = pendiente()?.colas
      if (!colas) return
      informando = true
      let salioBien = false
      try {
        // El servidor se la anota a quien dice el token: si en otra pestaña ya entró otra persona, no es ésta.
        const { data } = await supabase.auth.getSession()
        if (data.session?.user.id !== userId) return
        const { error } = await supabase.rpc('informar_cola_telefono', { p_dispositivo: idDeInstalacion(), p_colas: colas })
        if (error) {
          if (error.code === '42501' || error.code === 'PGRST202') noAntesDe = Date.now() + ESPERA_TRAS_UN_NO_MS
          throw errorDeSupabase(error, 'Sin conexión.')
        }
        informado = { colas, informadoAt: new Date() }
        anotarSiHay(userId, colas.length > 0)
        salioBien = true
      } catch (err) {
        logger.warn('[useInformarColaDelTelefono] No se pudo informar la cola:', err)
      } finally {
        informando = false
      }
      // Lo que cambió mientras se informaba.
      if (salioBien) programar()
    }
    const programar = (): void => {
      clearTimeout(timer)
      const hay = pendiente()
      if (hay) timer = setTimeout(() => { void informar() }, esperaParaInformar(hay.anterior, hay.colas, Date.now() - desde))
    }

    const cola = liveQuery(() => getPedidosEnElTelefono()).subscribe({
      next: ops => { operaciones = ops; programar() },
      error: err => { logger.warn('[useInformarColaDelTelefono] No se pudo leer la cola:', err) },
    })
    const reloj = setInterval(programar, CADA_CUANTO_SE_MIRA_MS)
    return () => {
      vivo = false
      cola.unsubscribe()
      clearTimeout(timer)
      clearInterval(reloj)
    }
  }, [userId, isOnline])
}
