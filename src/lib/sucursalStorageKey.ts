/**
 * La clave de `localStorage` con la sucursal activa. Vive aparte de `SucursalContext`
 * para que quien sólo necesita la clave (la limpieza de datos locales, que usa el
 * `ErrorBoundary`) no arrastre el cliente de Supabase al importarla.
 */
export const SUCURSAL_STORAGE_KEY = 'distribuidora_sucursal_activa'

/**
 * La clave con las últimas sucursales que el servidor confirmó para el usuario
 * (`SucursalContext`), para arrancar sin red. Vive acá por lo mismo: la limpieza
 * de datos locales la borra al cerrar sesión sin importar el contexto.
 */
export const SUCURSALES_CACHEADAS_STORAGE_KEY = 'distribuidora:ultimas-sucursales'
