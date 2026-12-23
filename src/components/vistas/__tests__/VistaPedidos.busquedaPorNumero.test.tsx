/**
 * Buscar por número de pedido (auditoría 01-5): la lista dice que se buscó por número, porque los filtros
 * de arriba siguen marcados y no rigen.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../../lib/supabase', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(),
}));
vi.mock('../../pedidos/PedidoCard', () => ({ default: () => <p>una boleta</p> }));
vi.mock('../../pedidos/PedidoFilters', () => ({ default: () => null }));
vi.mock('../../pedidos/PedidoStats', () => ({ default: () => null }));

import VistaPedidos, { type VistaPedidosProps } from '../VistaPedidos';
import { EMPTY_PEDIDO_STATS_SUMMARY } from '../../../hooks/queries';
import type { FiltrosPedidosState, PedidoDB } from '../../../types';

const filtros: FiltrosPedidosState = {
  fechaDesde: null, fechaHasta: null, estado: 'todos', estadoPago: 'todos',
  transportistaId: 'todos', usuarioId: 'todos', busqueda: '', conSalvedad: 'todos',
};

function montar(overrides: Partial<VistaPedidosProps>) {
  const props = {
    pedidos: [], totalCount: 0, statsSummary: EMPTY_PEDIDO_STATS_SUMMARY, paginaActual: 1, totalPaginas: 1,
    busqueda: '', filtros, isAdmin: true, isPreventista: false, isTransportista: false, userId: 'user-1',
    clientes: [], productos: [], loading: false, error: false, onRetry: vi.fn(), onBusquedaChange: vi.fn(),
    onFiltrosChange: vi.fn(), onPageChange: vi.fn(), transportistas: [], usuarios: [],
    ...overrides,
  } as unknown as VistaPedidosProps;
  render(<VistaPedidos {...props} />);
}

const UNA = [{ id: 16244, estado: 'entregado' }] as unknown as PedidoDB[];

describe('VistaPedidos › buscar por número', () => {
  it('sin resultado dice qué número buscó y cómo buscar una dirección', () => {
    montar({ busqueda: '#16244' });
    expect(screen.getByText(/No encontramos el pedido #16244/)).toHaveTextContent(/dirección/);
  });

  it('con resultado avisa que los filtros no rigen', () => {
    montar({ busqueda: '16244', pedidos: UNA, totalCount: 1 });
    expect(screen.getByText('Pedido #16244, tenga la fecha y el estado que tenga.')).toBeInTheDocument();
  });

  it.each([
    ['la lista anterior', UNA],
    ['ninguno', [] as PedidoDB[]],
  ])('mientras no llegó la respuesta dice que lo está buscando, con %s a la vista', (_antes, pedidos) => {
    montar({ busqueda: '16245', pedidos, buscando: true });
    expect(screen.getByRole('status')).toHaveTextContent('Buscando el pedido #16245…');
    expect(screen.queryByText(/No encontramos|tenga la fecha/)).not.toBeInTheDocument();
    expect(screen.queryByText('una boleta')).not.toBeInTheDocument();
  });

  it('buscar por cliente conserva la lista mientras carga', () => {
    montar({ busqueda: 'Kiosco', pedidos: UNA, buscando: true });
    expect(screen.getByText('una boleta')).toBeInTheDocument();
  });

  it.each(['', 'Kiosco', '1200'])('«%s» no es un número de pedido: nada cambia', (busqueda) => {
    montar({ busqueda });
    expect(screen.getByText('No hay pedidos')).toBeInTheDocument();
    expect(screen.queryByText(/Pedido #|el pedido #/)).not.toBeInTheDocument();
  });

  it('el pedido abierto desde un aviso sigue diciendo lo suyo', () => {
    montar({ busqueda: '16244', filtros: { ...filtros, pedidoId: '7' } });
    expect(screen.getByText(/No encontramos el pedido #7\./)).toBeInTheDocument();
    expect(screen.queryByText(/16244/)).not.toBeInTheDocument();
  });
});
