/**
 * TanStack Query hooks para los encuadres de impuestos internos (mig 277).
 *
 * Catálogos GLOBALES (sin sucursal): la ley es nacional y un id común hace que
 * un traspaso entre sucursales no tenga que mapear nada. Por eso las keys no
 * llevan sucursal.
 *
 * Cambiar una alícuota va por la RPC `cambiar_alicuota_ii`, nunca por dos
 * escrituras sueltas: cerrar la vigente y abrir la nueva por separado deja al
 * encuadre un instante sin tasa, y el refresco de la base pondría el impuesto
 * interno de todas sus fichas en 0.
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import type { AlicuotaII, EncuadreII } from '../../utils/impuestosInternos'

export interface CatalogoII {
  encuadres: EncuadreII[]
  alicuotas: AlicuotaII[]
}

export const impuestosInternosKeys = {
  all: ['impuestos_internos'] as const,
  catalogo: () => [...impuestosInternosKeys.all, 'catalogo'] as const,
}

async function fetchCatalogoII(): Promise<CatalogoII> {
  const [encuadres, alicuotas] = await Promise.all([
    supabase.from('ii_encuadres').select('id, nombre, criterio, activo').order('id'),
    supabase.from('ii_alicuotas').select('id, encuadre_id, tasa_nominal, vigente_desde, vigente_hasta').order('vigente_desde'),
  ])
  if (encuadres.error) throw errorDeSupabase(encuadres.error, 'Sin conexión: no se pudo cargar los impuestos internos. Revisá la señal e intentá de nuevo.')
  if (alicuotas.error) throw errorDeSupabase(alicuotas.error, 'Sin conexión: no se pudo cargar los impuestos internos. Revisá la señal e intentá de nuevo.')
  // Los bigint llegan como number y numeric como string: se normaliza una sola
  // vez acá para que nadie compare '1' con 1.
  return {
    encuadres: (encuadres.data ?? []).map(e => ({
      id: String(e.id),
      nombre: e.nombre,
      criterio: e.criterio ?? null,
      activo: e.activo,
    })),
    alicuotas: (alicuotas.data ?? []).map(a => ({
      id: String(a.id),
      encuadre_id: String(a.encuadre_id),
      tasa_nominal: Number(a.tasa_nominal),
      vigente_desde: a.vigente_desde,
      vigente_hasta: a.vigente_hasta ?? null,
    })),
  }
}

export function useCatalogoIIQuery() {
  return useQuery({
    queryKey: impuestosInternosKeys.catalogo(),
    queryFn: fetchCatalogoII,
    staleTime: 10 * 60 * 1000,
  })
}

export interface EncuadreIIInput {
  nombre: string
  criterio?: string | null
  activo?: boolean
}

export function useGuardarEncuadreIIMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, data }: { id?: string; data: EncuadreIIInput }) => {
      const nombre = data.nombre.trim()
      if (!nombre) throw new Error('El encuadre necesita un nombre')
      const fila = {
        nombre,
        criterio: data.criterio?.trim() || null,
        ...(data.activo !== undefined ? { activo: data.activo } : {}),
      }
      const query = id
        ? supabase.from('ii_encuadres').update(fila).eq('id', id).select('id').single()
        : supabase.from('ii_encuadres').insert([fila]).select('id').single()
      const { data: res, error } = await query
      if (error) {
        if (error.code === '23505') throw new Error(`Ya existe un encuadre llamado "${nombre}"`)
        // Los encuadres son de todas las sucursales: los edita sólo un admin que esté en todas
        // (decisión del dueño D49, 1564-b4 del plan #1603). El alta lo frena la policy (42501) y la
        // edición no encuentra la fila (PGRST116, el .single() sin filas).
        if (error.code === '42501' || error.code === 'PGRST116') {
          throw new Error('Los encuadres de impuestos internos los edita sólo un administrador de todas las sucursales.')
        }
        throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el encuadre se haya guardado. Revisá antes de reintentar.')
      }
      return String(res.id)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: impuestosInternosKeys.all })
    },
  })
}

export interface CambiarAlicuotaInput {
  encuadreId: string
  /** Fracción: 0.08 es el 8%. */
  tasaNominal: number
  /** 'YYYY-MM-DD'. Puede ser futura (mig 282): las fichas cambian ese día. */
  vigenteDesde: string
}

export function useCambiarAlicuotaIIMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ encuadreId, tasaNominal, vigenteDesde }: CambiarAlicuotaInput) => {
      if (!(tasaNominal >= 0 && tasaNominal < 1)) {
        throw new Error('La tasa nominal tiene que estar entre 0% y 100%')
      }
      const { error } = await supabase.rpc('cambiar_alicuota_ii', {
        p_encuadre_id: Number(encuadreId),
        p_tasa_nominal: tasaNominal,
        p_vigente_desde: vigenteDesde,
      })
      if (error) {
        // Desde la mig 282 la base ya no rechaza fechas futuras con 22023; si
        // vuelve a aparecer es otro dato inválido, y el mensaje de la base dice cuál.
        if (error.code === '22023') throw new Error(`La base rechazó la alícuota: ${error.message}`)
        // #1799: la alícuota rige para todas las sucursales; la cambia sólo un admin de todas (D49).
        if (error.code === '42501') throw new Error('Las alícuotas de impuestos internos las cambia sólo un administrador de todas las sucursales.')
        if (error.code === '23P01') throw new Error('Esa vigencia se superpone con otra alícuota del mismo encuadre.')
        throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que la alícuota se haya guardado. Revisá antes de reintentar.')
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: impuestosInternosKeys.all })
      // La base acaba de recalcular el impuesto interno de las fichas, en las
      // dos sucursales: se invalida el prefijo, no la key de una sola.
      queryClient.invalidateQueries({ queryKey: ['productos'] })
    },
  })
}

/**
 * Cancela una alícuota programada a futuro (mig 283, #914). La RPC la borra y
 * reabre la anterior en la misma transacción: borrarla a mano dejaría a la
 * anterior cerrada el día antes y al encuadre sin tasa desde esa fecha.
 */
export function useCancelarAlicuotaProgramadaMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (alicuotaId: string) => {
      const { error } = await supabase.rpc('cancelar_alicuota_programada', {
        p_alicuota_id: Number(alicuotaId),
      })
      if (error) {
        if (error.code === '42501') throw new Error('Una alícuota programada la cancela sólo un administrador de todas las sucursales.')
        if (error.code === '22023') throw new Error('Esa alícuota ya empezó a regir: no se puede cancelar. Para corregirla, cargá otra tasa.')
        if (error.code === 'P0002') throw new Error('Esa alícuota ya no existe: puede que la haya cancelado otra persona.')
        throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que la alícuota se haya cancelado. Revisá antes de reintentar.')
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: impuestosInternosKeys.all })
      // Hoy la tasa no cambia, pero la base corre el refresco igual: se
      // invalida el prefijo por las dudas, como al cambiar una tasa.
      queryClient.invalidateQueries({ queryKey: ['productos'] })
    },
  })
}
