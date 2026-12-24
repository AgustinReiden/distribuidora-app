/**
 * El buscador de la lista de Productos (01-4): sin tildes, con las palabras en cualquier orden y por
 * código, sin cambiar el orden de la tabla.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../lib/supabase', () => ({
  supabase: { rpc: vi.fn(), from: vi.fn() },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(),
}));

import VistaProductos from '../VistaProductos';
import type { ProductoDB } from '../../../types';

class ObservadorStub {
  observe(): void { /* no-op */ }
  unobserve(): void { /* no-op */ }
  disconnect(): void { /* no-op */ }
  takeRecords(): [] { return []; }
}
globalThis.ResizeObserver ??= ObservadorStub as unknown as typeof ResizeObserver;
globalThis.IntersectionObserver ??= ObservadorStub as unknown as typeof IntersectionObserver;

const base = { precio: 100, stock: 50, stock_minimo: 10, categoria: 'Cat' };
const PRODUCTOS = [
  { ...base, id: '1', codigo: 'X-500', nombre: 'Fideos de prueba' },
  { ...base, id: '2', codigo: 'MC3000', nombre: 'Manaos Cola 3L' },
  { ...base, id: '3', codigo: '7790150', nombre: 'Azúcar Ledesma 1KG' },
  { ...base, id: '4', codigo: '500', nombre: 'Yerba de prueba' },
] as unknown as ProductoDB[];

async function buscar(consulta: string): Promise<string[]> {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <VistaProductos
        productos={PRODUCTOS}
        productosStockBajo={[]}
        loading={false}
        isAdmin
        onNuevoProducto={vi.fn()}
        onEditarProducto={vi.fn()}
        onEliminarProducto={vi.fn()}
        onToggleActivoProducto={vi.fn()}
      />
    </MemoryRouter>,
  );
  await user.type(screen.getByRole('textbox', { name: 'Buscar productos' }), consulta);
  const tabla = screen.queryByRole('table');
  if (!tabla) return [];
  return within(tabla).getAllByRole('row').slice(1).map(fila =>
    PRODUCTOS.find(p => within(fila).queryByText(p.nombre))?.nombre ?? '?',
  );
}

describe('VistaProductos — el buscador', () => {
  it.each([
    ['cola manaos', ['Manaos Cola 3L']],
    ['azucar', ['Azúcar Ledesma 1KG']],
    ['7790150', ['Azúcar Ledesma 1KG']],
  ])('«%s»', async (consulta, esperado) => {
    expect(await buscar(consulta)).toEqual(esperado);
  });

  it('conserva el orden de la lista aunque haya un código exacto', async () => {
    expect(await buscar('500')).toEqual(['Fideos de prueba', 'Yerba de prueba']);
  });
});
