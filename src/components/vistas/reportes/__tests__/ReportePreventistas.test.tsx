/** El export de "Por Preventista". Componente importado directo (ver #514). */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import userEvent from '@testing-library/user-event';

interface HojaExcel {
  name: string;
  data: Record<string, unknown>[];
  columnWidths?: number[];
  formatos?: Record<string, string>;
}

const mockCrearExcel = vi.fn<(hojas: HojaExcel[], filename: string, auditoria?: unknown) => Promise<void>>(() =>
  Promise.resolve()
);

vi.mock('../../../../utils/excel', () => ({
  createMultiSheetExcel: (hojas: HojaExcel[], filename: string, auditoria?: unknown) => mockCrearExcel(hojas, filename, auditoria),
}));

vi.mock('../../../layout/LoadingSpinner', () => ({
  default: () => <div>cargando…</div>,
}));

import { ReportePreventistas } from '../ReportePreventistas';

const formatPrecio = (n: number): string => `$${n.toLocaleString('es-AR')}`;

const filas = [
  { id: 'u1', nombre: 'Christian', email: 'chris@x.com', totalVentas: 4000, cantidadPedidos: 9, totalPagado: 3000, totalPendiente: 1000 },
  { id: 'u2', nombre: 'Marcelo', email: 'marce@x.com', totalVentas: 1000, cantidadPedidos: 3, totalPagado: 1000, totalPendiente: 0 },
];

describe('ReportePreventistas › fila "(sin vendedor)" (#1297)', () => {
  it('muestra la fila sin id y la suma al total', () => {
    const conSinVendedor = [
      ...filas,
      { id: null, nombre: '(sin vendedor)', email: 'N/A', totalVentas: 500, cantidadPedidos: 2, totalPagado: 500, totalPendiente: 0 },
    ];
    renderReporte({ reportePreventistas: conSinVendedor as never });

    expect(screen.getByText('(sin vendedor)').closest('tr')).toHaveTextContent('$500');
    expect(screen.getByText('TOTAL').closest('tr')).toHaveTextContent('$5.500');
  });
});

describe('ReportePreventistas › redondeo (#1747)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sin redondeo no hay columna', () => {
    renderReporte();
    expect(screen.queryByRole('columnheader', { name: 'Redondeo' })).not.toBeInTheDocument();
  });

  it('con redondeo en algún vendedor: columna, total en el pie y en el Excel', async () => {
    const user = userEvent.setup();
    const conRedondeo = [
      { ...filas[0], totalRedondeo: 21 },
      { ...filas[1], totalRedondeo: -9 },
    ];
    renderReporte({ reportePreventistas: conRedondeo as never });

    expect(screen.getByRole('columnheader', { name: 'Redondeo' })).toBeInTheDocument();
    expect(screen.getByText('TOTAL').closest('tr')).toHaveTextContent('$12');

    await user.click(screen.getByRole('button', { name: /Exportar a Excel/i }));
    await waitFor(() => expect(mockCrearExcel).toHaveBeenCalledTimes(1));
    const [hojas] = mockCrearExcel.mock.calls[0];
    expect(mockCrearExcel.mock.calls[0][2]).toEqual(expect.objectContaining({ recurso: 'reporte.ventas_preventistas' }));
    expect(hojas[0].data[0]).toMatchObject({ Preventista: 'Christian', Redondeo: 21 });
    expect(hojas[0].data[hojas[0].data.length - 1]).toMatchObject({ Preventista: 'TOTAL', Redondeo: 12 });
  });
});

function renderReporte(props: Partial<ComponentProps<typeof ReportePreventistas>> = {}) {
  return render(
    <ReportePreventistas
      reportePreventistas={filas as never}
      loading={false}
      formatPrecio={formatPrecio}
      desde="2026-06-01"
      hasta="2026-08-20"
      {...props}
    />
  );
}

describe('ReportePreventistas › export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exporta una hoja con las ventas, lo pagado y lo pendiente', async () => {
    const user = userEvent.setup();
    renderReporte();

    await user.click(screen.getByRole('button', { name: /Exportar a Excel/i }));

    // El export hace un import() dinámico: hay que esperar la llamada, no leerla en el acto (#1006).
    await waitFor(() => expect(mockCrearExcel).toHaveBeenCalledTimes(1));
    const [hojas, nombreArchivo] = mockCrearExcel.mock.calls[0];
    // REP-5: además de la tabla, una hoja con el criterio de las columnas.
    expect(hojas.map((h) => h.name)).toEqual(['Por preventista', 'Criterio']);
    expect(hojas[0].data[0]).toMatchObject({
      Preventista: 'Christian',
      Email: 'chris@x.com',
      'Total ventas': 4000,
      Pedidos: 9,
      Pagado: 3000,
      Pendiente: 1000,
    });
    expect(nombreArchivo).toBe('ventas-por-preventista-2026-06-01_2026-08-20');
  });

  it('la última fila es el TOTAL, igual que el pie de la tabla', async () => {
    const user = userEvent.setup();
    renderReporte();

    await user.click(screen.getByRole('button', { name: /Exportar a Excel/i }));

    await waitFor(() => expect(mockCrearExcel).toHaveBeenCalledTimes(1));
    const [hojas] = mockCrearExcel.mock.calls[0];
    expect(hojas[0].data[hojas[0].data.length - 1]).toMatchObject({
      Preventista: 'TOTAL',
      'Total ventas': 5000,
      Pedidos: 12,
      Pagado: 4000,
      Pendiente: 1000,
    });
  });

  it('sin filtro de fecha el archivo dice "todo", no un rango inventado', async () => {
    const user = userEvent.setup();
    renderReporte({ desde: '', hasta: '' });

    await user.click(screen.getByRole('button', { name: /Exportar a Excel/i }));

    await waitFor(() => expect(mockCrearExcel).toHaveBeenCalledTimes(1));
    const [, nombreArchivo] = mockCrearExcel.mock.calls[0];
    expect(nombreArchivo).toBe('ventas-por-preventista-todo');
  });

  it('con media fecha el archivo dice cuál falta, no la inventa', async () => {
    const user = userEvent.setup();
    renderReporte({ desde: '2026-06-01', hasta: '' });

    await user.click(screen.getByRole('button', { name: /Exportar a Excel/i }));

    await waitFor(() => expect(mockCrearExcel).toHaveBeenCalledTimes(1));
    const [, nombreArchivo] = mockCrearExcel.mock.calls[0];
    expect(nombreArchivo).toBe('ventas-por-preventista-2026-06-01_hoy');
  });

  it('sin datos no hay botón que apretar', () => {
    renderReporte({ reportePreventistas: [] });
    expect(screen.queryByRole('button', { name: /Exportar a Excel/i })).not.toBeInTheDocument();
  });
});

describe('ReportePreventistas › criterio de las columnas (REP-5) y formato (REP-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const NOTA = /Ventas es de productos; Pagado y Pendiente son lo que hay que cobrar, con el envío/;

  it('avisa bajo la tabla que Pagado + Pendiente pueden sumar más que Ventas', () => {
    renderReporte();
    expect(screen.getByText(NOTA)).toBeInTheDocument();
  });

  it('el Excel lleva el criterio y los montos con formato', async () => {
    const user = userEvent.setup();
    renderReporte();
    await user.click(screen.getByRole('button', { name: /Exportar a Excel/i }));
    await waitFor(() => expect(mockCrearExcel).toHaveBeenCalledTimes(1));
    const [hojas] = mockCrearExcel.mock.calls[0];
    expect(String(hojas[1].data[0].Nota)).toMatch(NOTA);
    expect(hojas[0].formatos).toMatchObject({ 'Total ventas': 'moneda', Pedidos: 'entero', Pagado: 'moneda', Pendiente: 'moneda' });
  });
});

describe('ReportePreventistas › venta a empleados (#1727)', () => {
  // $ 100.000 a clientes y $ 10.000 a un empleado (1 boleta).
  const conEmpleados = [
    { id: 'u1', nombre: 'Christian', email: 'chris@x.com', totalVentas: 110000, cantidadPedidos: 5, totalPagado: 100000, totalPendiente: 0, ventasEmpleados: 10000, pedidosEmpleados: 1 },
  ];

  it('el filtro es el estado de afuera: avisa el cambio y muestra lo que le pasan', async () => {
    const onEmpleados = vi.fn();
    const { rerender } = renderReporte({ reportePreventistas: conEmpleados as never, empleados: 'incluir', onEmpleados });
    const select = screen.getByLabelText('Venta a empleados');
    expect(select).toHaveValue('incluir');
    expect(screen.getByText('TOTAL').closest('tr')).toHaveTextContent('$110.000');

    await userEvent.selectOptions(select, 'sacar');
    expect(onEmpleados).toHaveBeenCalledWith('sacar');

    rerender(
      <ReportePreventistas reportePreventistas={conEmpleados as never} loading={false} formatPrecio={formatPrecio}
        empleados="sacar" onEmpleados={onEmpleados} />
    );
    const total = screen.getByText('TOTAL').closest('tr');
    expect(total).toHaveTextContent('$100.000');
    expect(total).toHaveTextContent('4');
  });

  it('sin el manejador no muestra el filtro y cuenta la venta a empleados', () => {
    renderReporte({ reportePreventistas: conEmpleados as never });
    expect(screen.queryByLabelText('Venta a empleados')).not.toBeInTheDocument();
    expect(screen.getByText('TOTAL').closest('tr')).toHaveTextContent('$110.000');
  });
});
