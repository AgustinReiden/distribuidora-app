import { UserCog, UserPlus, Edit2 } from 'lucide-react';
import { getRolLabel } from '../../utils/formatters';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import CargandoContenido from '../ui/CargandoContenido';
import { SkeletonTable } from '../ui/Skeleton';
import { toneDeRol } from '../../lib/estadoTones';
import type { PerfilDB } from '../../types';
import { SinVidrio } from '../ui/vidrio';

export interface VistaUsuariosProps {
  usuarios: PerfilDB[];
  loading: boolean;
  /** No se pudieron cargar los emails (la RPC de D53): la lista sale igual, con el aviso. */
  errorEmails?: boolean;
  onReintentarEmails?: () => void;
  onEditarUsuario: (usuario: PerfilDB) => void;
  onNuevoUsuario: () => void;
}

export default function VistaUsuarios({
  usuarios,
  loading,
  errorEmails = false,
  onReintentarEmails,
  onEditarUsuario,
  onNuevoUsuario
}: VistaUsuariosProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Usuarios</h1>
        <Button variant="primary" size="md" onClick={onNuevoUsuario}>
          <UserPlus className="w-4 h-4" aria-hidden="true" />
          Nuevo usuario
        </Button>
      </div>

      {errorEmails && !loading && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
          <span>No se pudieron cargar los emails de los usuarios.</span>
          {onReintentarEmails && (
            <button type="button" onClick={onReintentarEmails} className="font-medium underline">
              Reintentar
            </button>
          )}
        </div>
      )}

      {loading ? <CargandoContenido><SkeletonTable rows={5} columns={5} /></CargandoContenido> : usuarios.length === 0 ? (
        <div className="text-center py-12 text-gray-500 dark:text-gray-400">
          <UserCog className="w-12 h-12 mx-auto mb-3 opacity-50" aria-hidden="true" />
          <p>No hay usuarios</p>
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm overflow-x-auto">
          <table className="w-full" role="table">
            <thead className="bg-gray-50 dark:bg-gray-700/50">
              <tr>
                <th scope="col" className="px-4 py-3 text-left text-sm font-medium text-gray-700 dark:text-gray-300">Nombre</th>
                <th scope="col" className="px-4 py-3 text-left text-sm font-medium text-gray-700 dark:text-gray-300">Email</th>
                <th scope="col" className="px-4 py-3 text-left text-sm font-medium text-gray-700 dark:text-gray-300">Rol</th>
                <th scope="col" className="px-4 py-3 text-left text-sm font-medium text-gray-700 dark:text-gray-300">Estado</th>
                <th scope="col" className="px-4 py-3 text-right text-sm font-medium text-gray-700 dark:text-gray-300">Acciones</th>
              </tr>
            </thead>
            <SinVidrio.Provider value>
              <tbody className="divide-y dark:divide-gray-700">
                {usuarios.map((usuario: PerfilDB) => (
                  <tr key={usuario.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors">
                    <td className="px-4 py-3 font-medium text-gray-800 dark:text-white">{usuario.nombre}</td>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{usuario.email}</td>
                    <td className="px-4 py-3">
                      <Badge tone={toneDeRol(usuario.rol)} className="py-1 text-sm font-normal">
                        {getRolLabel(usuario.rol)}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 rounded-full text-sm ${
                        usuario.activo ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400' : 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400'
                      }`}>
                        {usuario.activo ? 'Activo' : 'Inactivo'}
                      </span>
                      {usuario.clave_provisoria && (
                        <span className="block mt-1 text-xs text-amber-700 dark:text-amber-400">Falta que elija su clave</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        onClick={() => onEditarUsuario(usuario)}
                        variant="ghost"
                        size="iconSm"
                        className="text-blue-500 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30"
                        title="Editar"
                        aria-label={`Editar usuario ${usuario.nombre}`}
                      >
                        <Edit2 className="w-4 h-4" aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </SinVidrio.Provider>
          </table>
        </div>
      )}
    </div>
  );
}
