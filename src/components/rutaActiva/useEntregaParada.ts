/**
 * useEntregaParada — orquestación del flujo de entrega de una parada.
 *
 * Extraído de VistaRutaTransportista para compartirlo con la pantalla nueva
 * Ruta Activa (map-first). Maneja:
 *  - "Marcar entregado": si el pedido no está pagado y hay handler de pago,
 *    abre el modal de cobranza; si está pagado, marca directo.
 *  - Confirmación de pago → marca entregado al cerrar.
 *  - "Entregar sin cobrar" (cuenta corriente).
 *  - Reporte de salvedad por item.
 *
 * Los modales (ModalRegistrarPago, ModalSalvedadItem) los renderiza cada
 * pantalla con el estado que devuelve este hook.
 */
import { useRef, useState } from 'react';
import type {
  PedidoDB,
  ClienteDB,
  PedidoItemDB,
  ProductoDB,
  MotivoSalvedad,
  RegistrarSalvedadResult,
  Pago,
} from '../../types';
import type { MotivoNoEntrega } from '../../constants/motivosNoEntrega';

export interface PedidoConCliente extends PedidoDB {
  cliente?: ClienteDB;
  items: Array<PedidoItemDB & { producto?: ProductoDB }>;
  /**
   * Estado de la parada en `recorrido_pedidos` (no confundir con
   * `estado` del pedido). `marcar_no_entregado` deja el pedido de nuevo en
   * 'pendiente' — sin esto no hay forma de distinguir esa parada de una que
   * simplemente nunca se visitó.
   */
  estado_entrega?: string | null;
}

export interface DatosPago {
  clienteId: string;
  pedidoId: string | null;
  monto: number;
  formaPago: string;
  referencia: string;
  notas: string;
  fecha: string;
  /** Clave de idempotencia (mig 167): un reintento que el server reconoce lleva la misma. */
  clientRequestId?: string;
}

/** Un pago dividido sobre la boleta: todas las formas en una sola llamada y una sola clave. */
export interface DatosPagoDividido {
  clienteId: string;
  pedidoId: string;
  pagos: Array<{ formaPago: string; monto: number }>;
  notas: string;
  fecha: string;
  clientRequestId: string;
}

export interface DatosSalvedad {
  pedidoId: string;
  pedidoItemId: string;
  cantidadAfectada: number;
  motivo: MotivoSalvedad;
  descripcion?: string;
  fotoUrl?: string;
  devolverStock: boolean;
  clientRequestId?: string;
}

export interface UseEntregaParadaArgs {
  onMarcarEntregado: (pedido: PedidoDB) => void;
  onRegistrarPago?: (data: DatosPago) => Promise<unknown>;
  onRegistrarPagoDividido?: (data: DatosPagoDividido) => Promise<unknown>;
  onEntregarSinCobrar?: (pedido: PedidoDB) => void | Promise<void>;
  onRegistrarSalvedad?: (data: DatosSalvedad) => Promise<RegistrarSalvedadResult>;
  /** Marca la parada como no entregada (RPC marcar_no_entregado, mig 144). */
  onMarcarNoEntregado?: (pedidoId: string, motivo: MotivoNoEntrega, nota: string) => Promise<void>;
  /**
   * Las paradas como las trae la última lectura del recorrido. De acá sale el
   * saldo que se muestra al cobrar; sin ellas, el de la foto.
   */
  paradas?: PedidoConCliente[];
  /**
   * Un cobro falló o se quedó sin respuesta (#1410): puede haber entrado igual.
   * La pantalla vuelve a leer el recorrido para que el saldo que ve el chofer
   * no sea el de antes del intento.
   */
  onCobroSinConfirmar?: () => void;
}

export interface UseEntregaParadaReturn {
  /** Pedido con el modal de cobranza abierto (null = cerrado) */
  pedidoParaCobrar: PedidoConCliente | null;
  /**
   * Lo que falta cobrar de ese pedido, según la última lectura del recorrido
   * (`paradas`), no según la foto: tras un cobro sin confirmar, la foto puede
   * pedir de nuevo lo que ya entró (#1410).
   */
  saldoParaCobrar: number;
  /** Item con el modal de salvedad abierto (null = cerrado) */
  salvedadModal: { pedidoId: string; item: PedidoItemDB & { producto?: ProductoDB } } | null;
  /** Punto de entrada: decide entre cobrar primero o marcar directo */
  marcarEntregado: (pedido: PedidoConCliente) => void;
  /** Por qué se bloqueó la parada (p. ej. pedido sin datos de cliente). */
  errorCobranza: string | null;
  limpiarErrorCobranza: () => void;
  confirmarPago: (data: DatosPago) => Promise<Pago & { monto: number }>;
  confirmarPagoDividido: (data: DatosPagoDividido) => Promise<Pago & { monto: number }>;
  /**
   * El cobro en el reparto entró (#1699, `cobrar_en_reparto`): `quedaEnEsta` es lo que el server dice
   * que le queda a la boleta de esta parada después del cobro (la eligió el chofer, o lo de más la
   * pagó por FIFO: B5), o `null` si el cobro no la tocó. Si queda paga, sigue como un cobro (confirmar
   * la entrega); si no, la entrega a cuenta corriente.
   */
  confirmarCobroReparto: (quedaEnEsta: number | null) => Promise<void>;
  cerrarModalPago: () => void;
  entregarSinCobrar: () => Promise<void>;
  abrirSalvedad: (pedidoId: string, item: PedidoItemDB & { producto?: ProductoDB }) => void;
  guardarSalvedad: (data: DatosSalvedad) => Promise<RegistrarSalvedadResult>;
  cerrarSalvedad: () => void;
  /** Pedido con el modal de "no se pudo entregar" abierto (null = cerrado). */
  pedidoNoEntregado: PedidoConCliente | null;
  abrirNoEntrega: (pedido: PedidoConCliente) => void;
  cerrarNoEntrega: () => void;
  confirmarNoEntrega: (motivo: MotivoNoEntrega, nota: string) => Promise<void>;
  guardandoNoEntrega: boolean;
  errorNoEntrega: string | null;
}

export function useEntregaParada({
  onMarcarEntregado,
  onRegistrarPago,
  onRegistrarPagoDividido,
  onEntregarSinCobrar,
  onRegistrarSalvedad,
  onMarcarNoEntregado,
  paradas,
  onCobroSinConfirmar,
}: UseEntregaParadaArgs): UseEntregaParadaReturn {
  const [pedidoParaCobrar, setPedidoParaCobrar] = useState<PedidoConCliente | null>(null);
  const [salvedadModal, setSalvedadModal] = useState<{
    pedidoId: string;
    item: PedidoItemDB & { producto?: ProductoDB };
  } | null>(null);
  const [pedidoNoEntregado, setPedidoNoEntregado] = useState<PedidoConCliente | null>(null);
  const [guardandoNoEntrega, setGuardandoNoEntrega] = useState(false);
  // Motivo por el que una parada no se pudo ni cobrar ni entregar. La
  // pantalla lo muestra; sin esto el bloqueo sería mudo.
  const [errorCobranza, setErrorCobranza] = useState<string | null>(null);
  const [errorNoEntrega, setErrorNoEntrega] = useState<string | null>(null);
  // Si el pago del modal fue exitoso, al cerrarse se marca entregado.
  const pagoExitosoRef = useRef(false);
  // Cuánto se cobró en ESTA pasada del modal. `pedidoParaCobrar` es una foto
  // sacada al abrirlo: su `monto_pagado` sigue siendo el de antes del cobro,
  // y refrescar la query no la actualiza. Sin este acumulado, al cerrar se
  // marcaba entregado con el pedido "sin pagar" y el contenedor reabría el
  // modal de cobranza en vez de confirmar la entrega — el chofer cobraba,
  // veía "Pago registrado" y la parada le quedaba pendiente igual.
  // Es un acumulado y no un valor suelto porque el pago dividido llama a
  // `confirmarPago` una vez por forma de pago. Va por clave: reintentar un
  // dividido repite las líneas que ya entraron con su misma clave, y el server
  // las devuelve sin cobrarlas de nuevo; sumadas otra vez, inflaban lo cobrado.
  const montoCobradoRef = useRef<Map<string, number>>(new Map());

  const marcarEntregado = (pedido: PedidoConCliente): void => {
    if (onRegistrarPago && pedido.estado_pago !== 'pagado') {
      // Sin datos del cliente no se puede abrir la cobranza (ModalRegistrarPago
      // los necesita). Antes `&& pedido.cliente` estaba en esta condición y el
      // caso caía por abajo: la parada se marcaba entregada SIN pasar por el
      // cobro y sin registrar un peso — el chofer la veía en verde y seguía
      // viaje. Pasa de verdad: hay pedidos con `cliente_id` NULL, y el embed
      // `cliente:clientes(...)` también vuelve null si RLS tapa la fila.
      // Una boleta impaga que no se puede cobrar se frena, no se entrega.
      if (!pedido.cliente) {
        setErrorCobranza(
          `El pedido #${pedido.id} no tiene datos del cliente, así que no se puede cobrar. ` +
            'Avisá a la oficina antes de entregarlo.',
        );
        return;
      }
      pagoExitosoRef.current = false;
      montoCobradoRef.current = new Map();
      setPedidoParaCobrar(pedido);
      return;
    }
    onMarcarEntregado(pedido as PedidoDB);
  };

  const confirmarPago = async (data: DatosPago): Promise<Pago & { monto: number }> => {
    if (!onRegistrarPago) throw new Error('Handler de pago no disponible');
    let pago: unknown;
    try {
      pago = await onRegistrarPago(data);
    } catch (e) {
      onCobroSinConfirmar?.();
      throw e;
    }
    pagoExitosoRef.current = true;
    const clave = data.clientRequestId ?? `sin-clave-${montoCobradoRef.current.size}`;
    montoCobradoRef.current.set(clave, Number(data.monto) || 0);
    return pago as Pago & { monto: number };
  };

  // El dividido sobre la boleta es UN cobro (una llamada, una clave): suma lo
  // de todas sus formas bajo esa clave, así un reintento no lo cuenta dos veces.
  const confirmarPagoDividido = async (data: DatosPagoDividido): Promise<Pago & { monto: number }> => {
    if (!onRegistrarPagoDividido) throw new Error('Handler de pago no disponible');
    let pago: unknown;
    try {
      pago = await onRegistrarPagoDividido(data);
    } catch (e) {
      onCobroSinConfirmar?.();
      throw e;
    }
    pagoExitosoRef.current = true;
    montoCobradoRef.current.set(data.clientRequestId, data.pagos.reduce((s, p) => s + (Number(p.monto) || 0), 0));
    return pago as Pago & { monto: number };
  };

  const cerrarModalPago = (): void => {
    const pedido = pedidoParaCobrar;
    setPedidoParaCobrar(null);
    if (pagoExitosoRef.current && pedido) {
      // Se le suma lo cobrado recién a la foto, para que el contenedor vea el
      // pedido como quedó y siga por la rama de confirmar entrega. La lectura
      // viva puede saber más (#1410): un cobro que entró sin respuesta y que el
      // chofer después cargó con otro monto no está en lo cobrado de esta pasada.
      const cobrado = [...montoCobradoRef.current.values()].reduce((s, m) => s + m, 0);
      const vivo = paradas?.find(p => String(p.id) === String(pedido.id));
      const pagado = Math.max(
        (Number(pedido.monto_pagado) || 0) + cobrado,
        Number(vivo?.monto_pagado) || 0,
      );
      const total = Number(pedido.total) || 0;
      // Epsilon de un centavo: los montos son DECIMAL y el redondeo no debería
      // dejar una parada "parcial" por dos centavos.
      const estadoPago: PedidoDB['estado_pago'] =
        pagado >= total - 0.01 ? 'pagado' : pagado > 0 ? 'parcial' : 'pendiente';
      onMarcarEntregado({ ...pedido, monto_pagado: pagado, estado_pago: estadoPago } as PedidoDB);
    }
    pagoExitosoRef.current = false;
    montoCobradoRef.current = new Map();
  };

  const confirmarCobroReparto = async (quedaEnEsta: number | null): Promise<void> => {
    const pedido = pedidoParaCobrar;
    if (!pedido) return;
    const vivo = paradas?.find(p => String(p.id) === String(pedido.id));
    const total = Number(pedido.total) || 0;
    const pagadoAntes = Math.max(Number(pedido.monto_pagado) || 0, Number(vivo?.monto_pagado) || 0);
    // Lo que dice el server manda: el cobro no tocó la boleta (null) = sigue debiendo lo de antes.
    const queda = quedaEnEsta == null ? total - pagadoAntes : Number(quedaEnEsta) || 0;
    // Contra la foto: cerrarModalPago le suma esto a su `monto_pagado`.
    const canceladoEnEsta = Math.max(total - (Number(pedido.monto_pagado) || 0) - queda, 0);
    if (queda <= 0.01 || !onEntregarSinCobrar) {
      pagoExitosoRef.current = true;
      montoCobradoRef.current = new Map([['cobro-reparto', canceladoEnEsta]]);
      cerrarModalPago();
      return;
    }
    // La boleta de esta parada sigue debiendo (el cliente pagó boletas anteriores, la
    // «contraboleta», o pagó una parte): se entrega a cuenta corriente, como «Entregar sin cobrar».
    pagoExitosoRef.current = false;
    setPedidoParaCobrar(null);
    await onEntregarSinCobrar(pedido as PedidoDB);
  };

  // Entregar a cuenta corriente (sin cobrar). Si falla, propaga para que el
  // modal quede abierto y se pueda reintentar.
  const entregarSinCobrar = async (): Promise<void> => {
    const pedido = pedidoParaCobrar;
    if (!pedido || !onEntregarSinCobrar) return;
    pagoExitosoRef.current = false;
    await onEntregarSinCobrar(pedido as PedidoDB);
    setPedidoParaCobrar(null);
  };

  const abrirSalvedad = (pedidoId: string, item: PedidoItemDB & { producto?: ProductoDB }): void => {
    setSalvedadModal({ pedidoId, item });
  };

  const guardarSalvedad = async (data: DatosSalvedad): Promise<RegistrarSalvedadResult> => {
    if (!onRegistrarSalvedad) {
      return { success: false, error: 'Funcion no disponible' };
    }
    const result = await onRegistrarSalvedad(data);
    if (result.success) {
      setSalvedadModal(null);
    }
    return result;
  };

  const cerrarSalvedad = (): void => setSalvedadModal(null);

  const limpiarErrorCobranza = (): void => setErrorCobranza(null);

  // --- No entrega ---
  // El pedido NO se cancela: el RPC lo libera para re-rutearlo y le avisa al
  // preventista con el motivo.
  const abrirNoEntrega = (pedido: PedidoConCliente): void => {
    setErrorNoEntrega(null);
    setPedidoNoEntregado(pedido);
  };

  const cerrarNoEntrega = (): void => {
    setPedidoNoEntregado(null);
    setErrorNoEntrega(null);
  };

  const confirmarNoEntrega = async (motivo: MotivoNoEntrega, nota: string): Promise<void> => {
    const pedido = pedidoNoEntregado;
    if (!pedido || !onMarcarNoEntregado) return;
    setGuardandoNoEntrega(true);
    setErrorNoEntrega(null);
    try {
      await onMarcarNoEntregado(String(pedido.id), motivo, nota);
      setPedidoNoEntregado(null);
    } catch (e) {
      // Se deja el modal abierto para poder reintentar sin volver a elegir todo.
      setErrorNoEntrega((e as Error).message || 'No se pudo registrar la no entrega');
    } finally {
      setGuardandoNoEntrega(false);
    }
  };

  // La foto sigue mandando para el cierre (le suma lo cobrado en esta pasada);
  // el saldo que se muestra sale de la lectura viva.
  const pedidoVivo = pedidoParaCobrar
    ? paradas?.find(p => String(p.id) === String(pedidoParaCobrar.id)) ?? pedidoParaCobrar
    : null;
  const saldoParaCobrar = pedidoVivo
    ? (Number(pedidoVivo.total) || 0) - (Number(pedidoVivo.monto_pagado) || 0)
    : 0;

  return {
    pedidoNoEntregado,
    abrirNoEntrega,
    cerrarNoEntrega,
    confirmarNoEntrega,
    guardandoNoEntrega,
    errorNoEntrega,
    pedidoParaCobrar,
    saldoParaCobrar,
    salvedadModal,
    marcarEntregado,
    errorCobranza,
    limpiarErrorCobranza,
    confirmarPago,
    confirmarPagoDividido,
    confirmarCobroReparto,
    cerrarModalPago,
    entregarSinCobrar,
    abrirSalvedad,
    guardarSalvedad,
    cerrarSalvedad,
  };
}
