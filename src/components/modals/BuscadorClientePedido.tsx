/**
 * El buscador de cliente de un pedido (alta y «Cambiar cliente»): el campo, lo escrito y la lista.
 *
 * Lo escrito vive acá y no en el modal: así cada letra no vuelve a dibujar el alta entera con su lista
 * de productos (auditoría 14-4). Dónde se busca lo define `buscarClientes`.
 */
import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { buscarClientes } from '../../utils/buscarEntidades';
import type { ClienteDB } from '../../types';

const TOPE_RESULTADOS = 8;

export interface BuscadorClientePedidoProps {
  clientes: ClienteDB[];
  onElegir: (clienteId: string) => void;
  /** No se dibuja, pero conserva lo escrito (alta rápida abierta o cliente ya elegido). */
  oculto?: boolean;
  /** El cliente que no se ofrece: si es el que se busca, se dice eso y no que no existe. */
  excluido?: ClienteDB | null;
}

export default function BuscadorClientePedido({ clientes, onElegir, oculto, excluido }: BuscadorClientePedidoProps) {
  const [texto, setTexto] = useState<string>('');
  const escrito = texto.trim();
  const busca = texto.length >= 2 && escrito !== '';
  const coincidencias = useMemo(() => (busca ? buscarClientes(clientes, texto) : []), [busca, clientes, texto]);
  const mostrados = coincidencias.slice(0, TOPE_RESULTADOS);
  const sobran = coincidencias.length - mostrados.length;
  let aviso = '';
  if (sobran > 0) aviso = `Hay ${sobran} más, seguí escribiendo`;
  else if (busca && coincidencias.length === 0) {
    if (excluido && buscarClientes([excluido], texto).length > 0) aviso = 'Es el cliente que ya tiene el pedido';
    // Con la lista vacía (cargando o caída) no se puede decir que un cliente no existe.
    else if (clientes.length > 0) aviso = `No hay clientes con «${escrito}»`;
  }

  if (oculto) return null;

  return (
    <div>
      <div className="relative w-full">
        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5 pointer-events-none" />
        <input type="text" value={texto} onChange={e => setTexto(e.target.value)} autoComplete="off" className="block w-full pl-10 pr-3 py-3 min-h-11 text-base border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none" placeholder="Buscar por nombre, tel. o código" aria-label="Buscar cliente por nombre, dirección, CUIT, teléfono o código" />
      </div>
      {mostrados.length > 0 && (
        <div role="listbox" aria-label="Resultados de clientes" className="border dark:border-gray-600 rounded-lg max-h-40 overflow-y-auto mt-2">
          {mostrados.map(c => (
            <button
              type="button"
              role="option"
              aria-selected={false}
              key={c.id}
              className="w-full text-left p-3 hover:bg-blue-50 dark:hover:bg-blue-900/30 border-b dark:border-gray-600 focus:outline-none focus:bg-blue-100 dark:focus:bg-blue-900/50"
              onClick={() => { onElegir(c.id.toString()); setTexto(''); }}
            >
              <p className="font-medium dark:text-white">{c.nombre_fantasia}</p>
              {c.razon_social && c.razon_social !== c.nombre_fantasia && (
                <p className="text-xs text-gray-400">{c.razon_social}</p>
              )}
              <p className="text-sm text-gray-500 dark:text-gray-400">{c.direccion}</p>
            </button>
          ))}
        </div>
      )}
      {/* Siempre montado: un lector de pantalla no anuncia una región viva que nace con el texto puesto. */}
      <p aria-live="polite" aria-atomic="true" className={aviso ? 'mt-2 text-sm text-gray-500 dark:text-gray-400' : undefined}>{aviso}</p>
    </div>
  );
}
