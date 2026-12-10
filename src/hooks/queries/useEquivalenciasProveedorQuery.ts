/**
 * «Cómo factura» (#1775, paquete 4): las equivalencias de un proveedor (su código o descripción →
 * nuestro producto, con la razón de la unidad). Se leen por REST (admin, encargado y depósito de la
 * sucursal activa, por la policy) y se escriben sólo por `guardar_equivalencia_proveedor` y
 * `eliminar_equivalencia_proveedor` (admin y encargado): la tabla no tiene policies de escritura.
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { escaneoKeys } from './useEscaneoQuery'

export interface EquivalenciaProveedorFila {
  id: string
  producto_id: string
  codigo_proveedor: string | null
  descripcion: string
  unidades_factura: number | null
  unidades_stock: number | null
  etiqueta: string | null
  veces_usada: number
  ultimo_uso: string | null
}

export const equivalenciasKeys = {
  all: (sucursalId: number | null) => ['equivalencias-proveedor', sucursalId] as const,
  lista: (sucursalId: number | null, proveedorId: string) => [...equivalenciasKeys.all(sucursalId), proveedorId] as const,
}

const COLUMNAS = 'id, producto_id, codigo_proveedor, descripcion_original, descripcion_normalizada, unidades_factura, unidades_stock, etiqueta, veces_usada, ultimo_uso'

interface FilaCruda {
  id: number | string
  producto_id: number | string
  codigo_proveedor: string | null
  descripcion_original: string | null
  descripcion_normalizada: string
  unidades_factura: number | null
  unidades_stock: number | null
  etiqueta: string | null
  veces_usada: number | null
  ultimo_uso: string | null
}

export async function fetchEquivalenciasProveedor(proveedorId: string): Promise<EquivalenciaProveedorFila[]> {
  const { data, error } = await supabase
    .from('producto_equivalencias_proveedor')
    .select(COLUMNAS)
    .eq('proveedor_id', proveedorId)
    .order('id', { ascending: true })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar las equivalencias. Revisá la señal e intentá de nuevo.')
  return ((data ?? []) as unknown as FilaCruda[]).map(f => ({
    id: String(f.id),
    producto_id: String(f.producto_id),
    codigo_proveedor: f.codigo_proveedor,
    descripcion: f.descripcion_original?.trim() || f.descripcion_normalizada,
    unidades_factura: f.unidades_factura,
    unidades_stock: f.unidades_stock,
    etiqueta: f.etiqueta,
    veces_usada: f.veces_usada ?? 0,
    ultimo_uso: f.ultimo_uso,
  }))
}

export function useEquivalenciasProveedorQuery(proveedorId: string | null) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: equivalenciasKeys.lista(currentSucursalId, proveedorId ?? ''),
    queryFn: () => fetchEquivalenciasProveedor(proveedorId as string),
    enabled: !!proveedorId,
  })
}

export interface GuardarEquivalenciaInput {
  /** Sin id es un alta; con id, una corrección. */
  id?: string | null
  proveedorId: string
  productoId: string
  codigo: string | null
  descripcion: string
  /** Las dos en null = «sin dato» (manda la ficha); 1 y 1 = el proveedor factura 1:1 (#1786). */
  unidadesFactura: number | null
  unidadesStock: number | null
  etiqueta: string | null
}

interface RespuestaRpc {
  success?: boolean
  error?: string
}

function resultadoORechazo(data: unknown, error: { message?: string; code?: string } | null, porDefecto: string): void {
  if (error) throw errorDeSupabase(error as Parameters<typeof errorDeSupabase>[0], porDefecto)
  const res = (data ?? {}) as RespuestaRpc
  if (!res.success) throw new Error(res.error || porDefecto)
}

export async function guardarEquivalenciaProveedor(i: GuardarEquivalenciaInput): Promise<void> {
  const { data, error } = await supabase.rpc('guardar_equivalencia_proveedor', {
    p_id: i.id ? Number(i.id) : null,
    p_proveedor_id: Number(i.proveedorId),
    p_producto_id: Number(i.productoId),
    p_codigo: i.codigo,
    p_descripcion: i.descripcion,
    p_unidades_factura: i.unidadesFactura,
    p_unidades_stock: i.unidadesStock,
    p_etiqueta: i.etiqueta,
    // #1786: sin la marca, el server toma null las dos como un PWA viejo (conserva un 1 y 1 guardado).
    p_sin_razon: i.unidadesFactura === null,
  })
  resultadoORechazo(data, error, 'No se pudo guardar la equivalencia')
}

export async function eliminarEquivalenciaProveedor(id: string): Promise<void> {
  const { data, error } = await supabase.rpc('eliminar_equivalencia_proveedor', { p_id: Number(id) })
  resultadoORechazo(data, error, 'No se pudo borrar la equivalencia')
}

function useInvalidar(proveedorId: string) {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return () => {
    queryClient.invalidateQueries({ queryKey: equivalenciasKeys.lista(currentSucursalId, proveedorId) })
    // El escaneo de compras lee las mismas equivalencias.
    queryClient.invalidateQueries({ queryKey: escaneoKeys.candidatos(currentSucursalId, proveedorId) })
  }
}

export function useGuardarEquivalenciaMutation(proveedorId: string) {
  const invalidar = useInvalidar(proveedorId)
  return useMutation({ mutationFn: guardarEquivalenciaProveedor, onSuccess: invalidar })
}

export function useEliminarEquivalenciaMutation(proveedorId: string) {
  const invalidar = useInvalidar(proveedorId)
  return useMutation({ mutationFn: eliminarEquivalenciaProveedor, onSuccess: invalidar })
}
