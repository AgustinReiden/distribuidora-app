/**
 * El cobro en el reparto (#1699): el saldo del cliente que ve quien cobra y el cobro de varias
 * boletas con el redondeo.
 *
 *  - `useCobroRepartoClienteQuery` lee `cobro_reparto_cliente`: lo que debe el cliente, lo que tiene
 *    a favor, sus boletas abiertas (también las de otro chofer) y el margen de redondeo de la
 *    sucursal. La RPC deja leerlo al chofer que lleva hoy una boleta de ese cliente y a la oficina.
 *  - `useCobrarEnRepartoMutation` llama `cobrar_en_reparto`, el wrapper idempotente: la misma clave
 *    con lo mismo devuelve el cobro del primer intento.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { invalidarMora } from './invalidacionesDeuda'

export interface BoletaAbiertaReparto {
  id: string
  fecha: string
  estado: string
  total: number
  pagado: number
  falta: number
  /** La reparte quien está cobrando. */
  delQueCobra: boolean
}

export interface SaldoClienteReparto {
  clienteId: string
  margenRedondeo: number
  /** Lo que les falta a sus boletas abiertas. */
  debe: number
  /** De eso, lo de boletas que no se cobran en el reparto (PA: todavía no salieron). */
  debeNoCobrable: number
  /** Lo que tiene a favor (pagos sueltos). Se muestra; el cobro no lo usa (PB, dueño 02/12). */
  aFavor: number
  /** Las boletas que se cobran en el reparto (PA), de la más vieja a la más nueva. */
  boletas: BoletaAbiertaReparto[]
}

export const cobroRepartoKeys = {
  cliente: (clienteId: string | null) => ['cobro-reparto', clienteId] as const,
}

const SIN_CONEXION_SALDO = 'Sin conexión: no se pudo leer el saldo del cliente. Revisá la señal e intentá de nuevo.'
const SIN_CONEXION_COBRO = 'Sin conexión: no se sabe si el cobro entró. Volvé a intentar: con la misma clave no se cobra dos veces.'

export function leerSaldoClienteReparto(data: unknown): SaldoClienteReparto {
  const d = (data ?? {}) as Record<string, unknown>
  const boletas = Array.isArray(d.boletas) ? (d.boletas as Array<Record<string, unknown>>) : []
  return {
    clienteId: String(d.cliente_id ?? ''),
    margenRedondeo: Number(d.margen_redondeo ?? 0) || 0,
    debe: Number(d.debe ?? 0) || 0,
    debeNoCobrable: Number(d.debe_no_cobrable ?? 0) || 0,
    aFavor: Number(d.a_favor ?? 0) || 0,
    boletas: boletas.map(b => ({
      id: String(b.id),
      fecha: String(b.fecha ?? ''),
      estado: String(b.estado ?? ''),
      total: Number(b.total ?? 0) || 0,
      pagado: Number(b.pagado ?? 0) || 0,
      falta: Number(b.falta ?? 0) || 0,
      delQueCobra: b.del_que_cobra === true,
    })),
  }
}

export function useCobroRepartoClienteQuery(clienteId: string | null, enabled = true) {
  return useQuery({
    queryKey: cobroRepartoKeys.cliente(clienteId),
    enabled: enabled && !!clienteId,
    staleTime: 0,
    queryFn: async (): Promise<SaldoClienteReparto> => {
      const { data, error } = await supabase.rpc('cobro_reparto_cliente', { p_cliente_id: Number(clienteId) })
      if (error) throw errorDeSupabase(error, SIN_CONEXION_SALDO)
      return leerSaldoClienteReparto(data)
    },
  })
}

export interface CobrarEnRepartoInput {
  clienteId: string
  pedidoIds: string[]
  pagos: Array<{ formaPago: string; monto: number }>
  fecha: string
  notas?: string | null
  clientRequestId: string
}

export interface CobrarEnRepartoResult {
  cobrado: number
  debe: number
  redondeo: number
  aFavor: number
  idempotentReplay: boolean
  /** Lo que canceló cada boleta elegida, por id. */
  canceladoPorBoleta: Record<string, number>
  /**
   * B5: lo que le queda a cada boleta que tocó el cobro, por id: las elegidas y las que lo de más pagó
   * por FIFO (también la de la parada, si el chofer no la eligió).
   */
  quedaPorBoleta: Record<string, number>
}

export function leerResultadoCobroReparto(data: unknown): CobrarEnRepartoResult {
  const d = (data ?? {}) as Record<string, unknown>
  const boletas = Array.isArray(d.boletas) ? (d.boletas as Array<Record<string, unknown>>) : []
  const canceladoPorBoleta: Record<string, number> = {}
  const quedaPorBoleta: Record<string, number> = {}
  for (const b of boletas) {
    canceladoPorBoleta[String(b.pedido_id)] = Number(b.cancelado ?? 0) || 0
    if (b.queda != null) quedaPorBoleta[String(b.pedido_id)] = Number(b.queda) || 0
  }
  const porFifo = Array.isArray(d.por_fifo) ? (d.por_fifo as Array<Record<string, unknown>>) : []
  for (const f of porFifo) {
    if (f.queda != null) quedaPorBoleta[String(f.pedido_id)] = Number(f.queda) || 0
  }
  return {
    cobrado: Number(d.cobrado ?? 0) || 0,
    debe: Number(d.debe ?? 0) || 0,
    redondeo: Number(d.redondeo ?? 0) || 0,
    aFavor: Number(d.a_favor ?? 0) || 0,
    idempotentReplay: d.idempotent_replay === true,
    canceladoPorBoleta,
    quedaPorBoleta,
  }
}

export function useCobrarEnRepartoMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: CobrarEnRepartoInput): Promise<CobrarEnRepartoResult> => {
      const { data, error } = await supabase.rpc('cobrar_en_reparto', {
        p_cliente_id: Number(input.clienteId),
        p_pedido_ids: input.pedidoIds.map(Number),
        p_metodos: input.pagos.map(p => ({ forma_pago: p.formaPago, monto: p.monto })),
        p_fecha: input.fecha,
        p_notas: input.notas || null,
        p_client_request_id: input.clientRequestId,
      })
      if (error) throw errorDeSupabase(error, SIN_CONEXION_COBRO)
      return leerResultadoCobroReparto(data)
    },
    onSettled: (_data, _error, input) => {
      // Entró o pudo haber entrado: todo lo que muestra la deuda del cliente se vuelve a leer.
      void queryClient.invalidateQueries({ queryKey: cobroRepartoKeys.cliente(input.clienteId) })
      void queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      void queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      void queryClient.invalidateQueries({ queryKey: ['clientes'] })
      invalidarMora(queryClient)
    },
  })
}

/**
 * PE (decisión del dueño 02/12): «Quitar redondeo» de un cobro, desde la ficha del cliente. Sólo admin y
 * encargado, con motivo (lo hace cumplir `quitar_redondeo_cobro`). De menos, la boleta vuelve a deber lo
 * redondeado; de más, lo redondeado queda a favor del cliente (y paga por FIFO sus otras boletas abiertas).
 * La caja de quien cobró no se mueve.
 */
export function useQuitarRedondeoMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ pagoId, motivo }: { pagoId: string; motivo: string }) => {
      const { data, error } = await supabase.rpc('quitar_redondeo_cobro', { p_pago_id: Number(pagoId), p_motivo: motivo })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se sabe si se quitó el redondeo. Revisá el cobro antes de reintentar.')
      return data as Record<string, unknown> | null
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      void queryClient.invalidateQueries({ queryKey: ['clientes'] })
      // Los pagos y el saldo de la ficha son estado local: los refresca la ficha (onHecho).
      invalidarMora(queryClient)
    },
  })
}
