/**
 * TanStack Query hooks para Usuarios/Perfiles
 * Reemplaza el hook useUsuarios con mejor cache y gestión de estado
 *
 * Multi-tenant (H11): las query keys están scopeadas por sucursalId. Los
 * usuarios visibles dependen de usuario_sucursales vía RLS, así que la
 * misma llamada devuelve distintas filas para distintas sucursales.
 */
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import type { PerfilDB } from '../../types'
import { PERFIL_COLUMNAS } from '../../lib/perfilColumnas'
import type { SucursalesDeUsuario } from './useGestionUsuarios'

// Query keys scoped by sucursalId (multi-tenant). Using function factories so
// every cache entry lives under its own tenant prefix and a sucursal switch
// invalidates cleanly via the `['usuarios', sucursalId]` prefix.
export const usuariosKeys = {
  all: (sucursalId: number | null) => ['usuarios', sucursalId] as const,
  lists: (sucursalId: number | null) => [...usuariosKeys.all(sucursalId), 'list'] as const,
  list: (sucursalId: number | null, filters: Record<string, unknown>) =>
    [...usuariosKeys.lists(sucursalId), filters] as const,
  details: (sucursalId: number | null) => [...usuariosKeys.all(sucursalId), 'detail'] as const,
  detail: (sucursalId: number | null, id: string) => [...usuariosKeys.details(sucursalId), id] as const,
  byRol: (sucursalId: number | null, rol: string) => [...usuariosKeys.all(sucursalId), 'rol', rol] as const,
  transportistas: (sucursalId: number | null) => [...usuariosKeys.all(sucursalId), 'transportistas'] as const,
  preventistas: (sucursalId: number | null) => [...usuariosKeys.all(sucursalId), 'preventistas'] as const,
  preventistasAsignables: (sucursalId: number | null) => [...usuariosKeys.all(sucursalId), 'preventistasAsignables'] as const,
  preventistasAsignablesConExtra: (sucursalId: number | null) =>
    [...usuariosKeys.preventistasAsignables(sucursalId), 'conExtraPreventista'] as const,
  vendedoresComisionables: (sucursalId: number | null) => [...usuariosKeys.all(sucursalId), 'vendedoresComisionables'] as const,
  rolesExtra: (sucursalId: number | null, id: string) =>
    [...usuariosKeys.all(sucursalId), 'rolesExtra', id] as const,
}

// Types
interface UsuarioUpdateInput {
  nombre?: string
  rol?: string
  zona?: string | null
  activo?: boolean
  /**
   * Los roles extra de la sucursal activa (C4b v2): van en el mismo guardado que el perfil. Sin
   * la clave no se tocan.
   */
  rolesExtra?: string[]
  /** En qué sucursales trabaja, en el mismo guardado. Sin la clave no se tocan. */
  sucursales?: SucursalesDeUsuario
}

// Fetch functions
//
// Multi-tenant: filtramos perfiles por sucursal activa via inner join con
// usuario_sucursales. Un preventista/encargado/etc. solo debe ser visible en
// la(s) sucursal(es) donde fue asignado. Requiere policy RLS
// `usuario_sucursales_select_sucursal_activa` (migración 007) para que el
// join sea visible a admin/encargado.
async function fetchUsuarios(sucursalId: number | null): Promise<PerfilDB[]> {
  if (!sucursalId) return []
  const { data, error } = await supabase
    .from('perfiles')
    .select(`${PERFIL_COLUMNAS}, usuario_sucursales!inner(sucursal_id)`)
    .eq('usuario_sucursales.sucursal_id', sucursalId)
    .order('nombre')

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los usuarios. Revisá la señal e intentá de nuevo.')
  // Sin el email (1601-b5): la pantalla de usuarios lo pide aparte (useEmailsDeUsuariosQuery).
  return (data as unknown as PerfilDB[]) || []
}

async function fetchUsuarioById(id: string): Promise<PerfilDB | null> {
  const { data, error } = await supabase
    .from('perfiles')
    .select(PERFIL_COLUMNAS)
    .eq('id', id)
    .single()

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el usuario. Revisá la señal e intentá de nuevo.')
  return data as PerfilDB
}

async function fetchUsuariosByRol(sucursalId: number | null, rol: string): Promise<PerfilDB[]> {
  if (!sucursalId) return []
  const { data, error } = await supabase
    .from('perfiles')
    .select(`${PERFIL_COLUMNAS}, usuario_sucursales!inner(sucursal_id)`)
    .eq('rol', rol)
    .eq('activo', true)
    .eq('usuario_sucursales.sucursal_id', sucursalId)
    .order('nombre')

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los usuarios. Revisá la señal e intentá de nuevo.')
  return (data as PerfilDB[]) || []
}

// Quien puede recibir la ruta del dia: el rol primario `transportista` MAS
// quien tenga esa capacidad extra en la sucursal (perfil_roles, mig 155) — el
// preventista que acompaña al camion. Por eso no se puede filtrar con
// .eq('rol', 'transportista'): traemos los activos de la sucursal (son pocos,
// menos de 15 por sucursal) y resolvemos el rol efectivo en memoria.
async function fetchTransportistas(sucursalId: number | null): Promise<PerfilDB[]> {
  if (!sucursalId) return []
  // El embed de perfil_roles va desambiguado con el nombre de la FK: la tabla
  // apunta a `perfiles` DOS veces (usuario_id y created_by), y sin el hint
  // PostgREST rechaza la consulta entera con PGRST201 -- el picker quedaria
  // vacio, no incompleto. Mismo patron que pedidos!transportista_id_fkey.
  const { data, error } = await supabase
    .from('perfiles')
    .select(`${PERFIL_COLUMNAS}, usuario_sucursales!inner(sucursal_id), perfil_roles!perfil_roles_usuario_id_fkey(rol, sucursal_id)`)
    .eq('activo', true)
    .eq('usuario_sucursales.sucursal_id', sucursalId)
    .order('nombre')

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los transportistas. Revisá la señal e intentá de nuevo.')

  type ConRolesExtra = PerfilDB & { perfil_roles?: Array<{ rol: string; sucursal_id: number }> }
  return ((data ?? []) as ConRolesExtra[]).filter(p =>
    p.rol === 'transportista'
    || (p.perfil_roles ?? []).some(r => r.rol === 'transportista' && r.sucursal_id === sucursalId)
  )
}

// Roles extra de un usuario en la sucursal activa (mig 155).
async function fetchPerfilRoles(usuarioId: string, sucursalId: number): Promise<string[]> {
  const { data, error } = await supabase
    .from('perfil_roles')
    .select('rol')
    .eq('usuario_id', usuarioId)
    .eq('sucursal_id', sucursalId)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los roles del usuario. Revisá la señal e intentá de nuevo.')
  return ((data ?? []) as Array<{ rol: string }>).map(r => r.rol)
}

// Deja los roles extra del usuario en la sucursal activa como pide la ficha, en UNA llamada y una
// transacción (`guardar_roles_extra`, C4b de #1603; 1561-b12). Antes eran un DELETE y un INSERT
// REST: si fallaba el segundo, el usuario quedaba sin el rol (por ejemplo, sin poder repartir) y
// el front sólo podía avisar. La RPC valida lo mismo que la policy: admin activo que abarca las
// sucursales del usuario, y el usuario es de la sucursal activa. Repetirla no cambia nada.
async function asignarPerfilRoles(
  usuarioId: string,
  _sucursalId: number,
  roles: string[],
): Promise<void> {
  const { error } = await supabase.rpc('guardar_roles_extra', { p_usuario_id: usuarioId, p_roles: roles })
  if (error) {
    throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio de roles. Podés volver a guardar: deja los roles como los marcaste.')
  }
}

async function fetchPreventistas(sucursalId: number | null): Promise<PerfilDB[]> {
  if (!sucursalId) return []
  const { data, error } = await supabase
    .from('perfiles')
    .select(`${PERFIL_COLUMNAS}, usuario_sucursales!inner(sucursal_id)`)
    .eq('rol', 'preventista')
    .eq('activo', true)
    .eq('usuario_sucursales.sucursal_id', sucursalId)
    .order('nombre')

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los preventistas. Revisá la señal e intentá de nuevo.')
  return (data as PerfilDB[]) || []
}

// Lista de usuarios que pueden ser asignados como preventista de un pedido:
// admin + preventista. Usada por admin para asignar quien "tomo" el pedido
// (etiquetas, estadisticas, comisiones).
//
// Con `conExtraPreventista` suma a quien actúa como preventista en la sucursal por el rol extra
// (perfil_roles, sin ser admin ni encargado): es la regla con la que actualizar_preventista_pedido
// acepta el destino desde la ola 3 (T9, _preventista_activo_de_sucursal). Va aparte y sólo para el
// cambio de vendedor de la edición: el alta (crear_pedido_completo) todavía exige rol base admin o
// preventista, y ofrecerlo en ModalPedido daría un rechazo. Sin embed a perfil_roles: tiene dos FKs a
// perfiles (usuario_id y created_by) y el embed sería ambiguo (PGRST201).
async function fetchPreventistasAsignables(sucursalId: number | null, conExtraPreventista = false): Promise<PerfilDB[]> {
  if (!sucursalId) return []
  const { data, error } = await supabase
    .from('perfiles')
    .select(`${PERFIL_COLUMNAS}, usuario_sucursales!inner(sucursal_id)`)
    .in('rol', ['admin', 'preventista'])
    .eq('activo', true)
    .eq('usuario_sucursales.sucursal_id', sucursalId)
    .order('nombre')

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los preventistas. Revisá la señal e intentá de nuevo.')
  const base = (data as PerfilDB[]) || []
  if (!conExtraPreventista) return base

  const extras = await supabase
    .from('perfil_roles')
    .select('usuario_id')
    .eq('sucursal_id', sucursalId)
    .eq('rol', 'preventista')
  if (extras.error) throw errorDeSupabase(extras.error, 'Sin conexión: no se pudo cargar los preventistas. Revisá la señal e intentá de nuevo.')
  const ids = [...new Set((extras.data ?? []).map(r => String((r as { usuario_id: string }).usuario_id)))]
    .filter(id => !base.some(p => p.id === id))
  if (ids.length === 0) return base

  const conExtra = await supabase
    .from('perfiles')
    .select(`${PERFIL_COLUMNAS}, usuario_sucursales!inner(sucursal_id)`)
    .in('id', ids)
    .not('rol', 'in', '(admin,encargado)')
    .eq('activo', true)
    .eq('usuario_sucursales.sucursal_id', sucursalId)
  if (conExtra.error) throw errorDeSupabase(conExtra.error, 'Sin conexión: no se pudo cargar los preventistas. Revisá la señal e intentá de nuevo.')
  return [...base, ...((conExtra.data as PerfilDB[]) || [])]
    .sort((a, b) => (a.nombre ?? '').localeCompare(b.nombre ?? ''))
}

// Padron de quienes PUEDEN vender, para las reglas de comision.
//
// Es una tercera lista a proposito, y no un ensanche de las dos de arriba:
// `fetchPreventistas` la usan ModalCliente y RecorridoPreventistaContainer,
// donde filtrar por rol si es lo correcto, y `fetchPreventistasAsignables`
// decide quien puede ser el `usuario_id` de un pedido. Tocar cualquiera de las
// dos cambiaria pantallas que no tienen nada que ver con comisiones.
//
// Los tres roles salen de quien puede ser el vendedor de un pedido segun
// `crear_pedido_completo` (mig 205). Los transportistas quedan afuera: no
// pueden serlo, y en los datos no tienen ni un pedido.
async function fetchVendedoresComisionables(sucursalId: number | null): Promise<PerfilDB[]> {
  if (!sucursalId) return []
  const { data, error } = await supabase
    .from('perfiles')
    .select(`${PERFIL_COLUMNAS}, usuario_sucursales!inner(sucursal_id)`)
    .in('rol', ['admin', 'encargado', 'preventista'])
    .eq('activo', true)
    .eq('usuario_sucursales.sucursal_id', sucursalId)
    .order('nombre')

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los vendedores. Revisá la señal e intentá de nuevo.')
  return (data as PerfilDB[]) || []
}

// Mutation functions

/** La policy no deja ver ni cambiar al usuario: cero filas (PGRST116). */
const MENSAJE_USUARIO_AJENO =
  'No podés editar a este usuario: también trabaja en sucursales que no son tuyas. Lo edita un admin de todas ellas.'

/**
 * El perfil (nombre, rol, activo, zona) y los roles extra de la sucursal activa en UNA llamada
 * (`guardar_usuario`, C4b v2 de #1603). Antes eran el PATCH de `perfiles` y después
 * `guardar_roles_extra`: si fallaba la segunda, el perfil quedaba y los roles no. La RPC corre
 * como quien llama, así que rigen la misma policy (`perfiles_update_admin`) y los mismos triggers
 * que con el REST. Devuelve sólo lo que escribe (no el email).
 */
async function updateUsuario({ id, data: usuario }: { id: string; data: UsuarioUpdateInput }): Promise<PerfilDB> {
  const { rolesExtra, sucursales, ...campos } = usuario
  const { data, error } = await supabase.rpc('guardar_usuario', {
    p_usuario: {
      id, campos,
      ...(rolesExtra !== undefined ? { roles_extra: rolesExtra } : {}),
      ...(sucursales ? { sucursales: { ids: sucursales.ids, default: sucursales.porDefecto } } : {}),
    },
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar los cambios del usuario. Podés volver a guardar: deja el usuario como lo cargaste.')
  const r = data as { perfil?: Partial<PerfilDB> | null } | null
  return { id, ...(r?.perfil ?? {}) } as PerfilDB
}

async function toggleUsuarioActivo(id: string, activo: boolean): Promise<PerfilDB> {
  const { data, error } = await supabase
    .from('perfiles')
    .update({ activo })
    .eq('id', id)
    .select(PERFIL_COLUMNAS)
    .single()

  // Mismo caso que `updateUsuario`: activar o desactivar a alguien de otra
  // sucursal da cero filas, y sin esto la pantalla mostraba «Cannot coerce the
  // result to a single JSON object» (#1599, b2).
  if (error?.code === 'PGRST116') {
    throw new Error(MENSAJE_USUARIO_AJENO)
  }
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio de estado del usuario. Revisá la ficha del usuario antes de reintentar, puede haber quedado hecho.')
  return data as PerfilDB
}

// Hooks

/**
 * Hook para obtener todos los usuarios
 */
export function useUsuariosQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: usuariosKeys.lists(currentSucursalId),
    queryFn: () => fetchUsuarios(currentSucursalId),
    enabled: !!currentSucursalId,
    staleTime: 10 * 60 * 1000, // 10 minutos - usuarios cambian poco
  })
}

/**
 * Hook para obtener un usuario por ID
 */
export function useUsuarioQuery(id: string) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: usuariosKeys.detail(currentSucursalId, id),
    queryFn: () => fetchUsuarioById(id),
    enabled: !!id,
  })
}

/**
 * Hook para obtener usuarios por rol
 */
export function useUsuariosByRolQuery(rol: string) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: usuariosKeys.byRol(currentSucursalId, rol),
    queryFn: () => fetchUsuariosByRol(currentSucursalId, rol),
    enabled: !!rol && !!currentSucursalId,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Hook para obtener transportistas activos
 */
export function useTransportistasQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: usuariosKeys.transportistas(currentSucursalId),
    queryFn: () => fetchTransportistas(currentSucursalId),
    enabled: !!currentSucursalId,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Roles extra del usuario en la sucursal activa (mig 155). Solo admin/encargado
 * ven los de otros; cualquiera ve los propios.
 */
export function usePerfilRolesQuery(usuarioId: string | undefined) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: usuariosKeys.rolesExtra(currentSucursalId, usuarioId || ''),
    queryFn: () => fetchPerfilRoles(usuarioId!, currentSucursalId!),
    enabled: !!usuarioId && !!currentSucursalId,
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * Reemplaza los roles extra del usuario en la sucursal activa. Solo admin
 * (lo hace cumplir la policy perfil_roles_write_admin).
 */
export function useAsignarPerfilRolesMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ usuarioId, roles }: { usuarioId: string; roles: string[] }) => {
      if (!currentSucursalId) {
        return Promise.reject(new Error('No hay sucursal activa'))
      }
      return asignarPerfilRoles(usuarioId, currentSucursalId, roles)
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: usuariosKeys.rolesExtra(currentSucursalId, variables.usuarioId),
      })
      // El picker de "quien lleva la ruta" tiene staleTime de 10 min: sin esta
      // invalidacion, quien arma la ruta no veria al usuario recien habilitado.
      queryClient.invalidateQueries({
        queryKey: usuariosKeys.transportistas(currentSucursalId),
      })
    },
  })
}

/**
 * Hook para obtener preventistas activos
 */
export function usePreventistasQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: usuariosKeys.preventistas(currentSucursalId),
    queryFn: () => fetchPreventistas(currentSucursalId),
    enabled: !!currentSucursalId,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Hook para obtener todos los usuarios que pueden ser asignados como
 * preventista de un pedido (admin + preventista activos).
 */
export function usePreventistasAsignablesQuery({ conExtraPreventista = false }: { conExtraPreventista?: boolean } = {}) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: conExtraPreventista
      ? usuariosKeys.preventistasAsignablesConExtra(currentSucursalId)
      : usuariosKeys.preventistasAsignables(currentSucursalId),
    queryFn: () => fetchPreventistasAsignables(currentSucursalId, conExtraPreventista),
    enabled: !!currentSucursalId,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Padron de quienes pueden vender (admin + encargado + preventista activos).
 * Es el piso estable del desplegable de reglas de comision: no depende del
 * periodo que se este mirando.
 */
export function useVendedoresComisionablesQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: usuariosKeys.vendedoresComisionables(currentSucursalId),
    queryFn: () => fetchVendedoresComisionables(currentSucursalId),
    enabled: !!currentSucursalId,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Hook para actualizar un usuario
 */
export function useActualizarUsuarioMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: updateUsuario,
    onSuccess: (updatedUsuario, variables) => {
      // Dejar una sucursal suelta zonas y clientes, y lo saca de las listas: se vuelve a pedir todo.
      if (variables.data.sucursales) {
        void queryClient.invalidateQueries()
        return
      }
      // Lo que devolvió el server se suma a lo que ya había (la RPC no devuelve el email).
      queryClient.setQueryData<PerfilDB>(usuariosKeys.detail(currentSucursalId, updatedUsuario.id),
        (old) => (old ? { ...old, ...updatedUsuario } : old))
      queryClient.setQueryData<PerfilDB[]>(usuariosKeys.lists(currentSucursalId), (old) => {
        if (!old) return old
        return old.map(u => u.id === updatedUsuario.id ? { ...u, ...updatedUsuario } : u)
      })
      if (variables.data.rolesExtra !== undefined) {
        queryClient.invalidateQueries({ queryKey: usuariosKeys.rolesExtra(currentSucursalId, updatedUsuario.id) })
      }
      // Invalidar listas por rol
      if (updatedUsuario.rol) {
        queryClient.invalidateQueries({ queryKey: usuariosKeys.byRol(currentSucursalId, updatedUsuario.rol) })
      }
      queryClient.invalidateQueries({ queryKey: usuariosKeys.transportistas(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: usuariosKeys.preventistas(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: usuariosKeys.preventistasAsignables(currentSucursalId) })
    },
  })
}

/**
 * Hook para activar/desactivar un usuario
 */
export function useToggleUsuarioActivoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ id, activo }: { id: string; activo: boolean }) => toggleUsuarioActivo(id, activo),
    onSuccess: (updatedUsuario) => {
      queryClient.setQueryData(usuariosKeys.detail(currentSucursalId, updatedUsuario.id), updatedUsuario)
      queryClient.setQueryData<PerfilDB[]>(usuariosKeys.lists(currentSucursalId), (old) => {
        if (!old) return [updatedUsuario]
        return old.map(u => u.id === updatedUsuario.id ? updatedUsuario : u)
      })
      queryClient.invalidateQueries({ queryKey: usuariosKeys.transportistas(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: usuariosKeys.preventistas(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: usuariosKeys.preventistasAsignables(currentSucursalId) })
    },
  })
}
