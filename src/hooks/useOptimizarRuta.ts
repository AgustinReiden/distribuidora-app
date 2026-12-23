import { useState, useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { supabase } from './supabase/base';
import { parsearFranjas } from '../utils/horariosCliente';
import { barridasEfectivas, clasificarBarrida, type Barrida } from '../utils/barridas';
import { mensajeErrorFuncion } from '../utils/mensajeErrorFuncion';
import type { PedidoDB, ClienteDB } from '../types';

// ============================================================================
// TYPES
// ============================================================================

export interface DepositoCoords {
  lat: number;
  lng: number;
}

export interface PedidoParaOptimizar {
  pedido_id: string;
  cliente_id: string;
  cliente_nombre: string;
  direccion: string;
  latitud: number;
  longitud: number;
}

export interface OrdenOptimizadoItem {
  pedido_id: string;
  orden: number;
  cliente_nombre?: string;
  direccion?: string;
  latitud?: number;
  longitud?: number;
  /** Bloque horario que le tocó (solo si se optimizó por barridas). */
  barrida?: Barrida;
  /** "HH:MM" estimado de llegada según el plan del optimizador. */
  hora_estimada?: string;
}

export interface RutaOptimizadaResponse {
  success?: boolean;
  total_pedidos: number;
  orden_optimizado?: OrdenOptimizadoItem[];
  distancia_total?: number;
  duracion_total?: number;
  /** Lo mismo, ya escrito para mostrar: lo arma la edge function. */
  distancia_formato?: string;
  duracion_formato?: string;
  /** Se guardó en el orden de la lista, sin pasar por el optimizador (03-5). */
  sin_optimizar?: boolean;
  /**
   * De quién es la ruta, para qué día y con qué pedidos. Los pone quien la guarda (03-2): lo que se
   * muestra y se imprime sale de acá, no de lo que esté elegido en la pantalla en ese momento.
   */
  transportista_id?: string;
  fecha?: string;
  pedidos?: PedidoDB[];
  /**
   * Polylines codificadas (Google encoded polyline, una por tramo) de la ruta
   * real sobre las calles. El front las decodifica y dibuja. Se persisten en
   * recorridos.polylines al aplicar el orden.
   */
  polylines?: string[];
  mensaje?: string;
  error?: string;
}

/**
 * Ventanas horarias de un pedido, derivadas del horario del cliente.
 *
 * Son varias franjas y no una sola: un local de horario cortado (08-14 y 17-23)
 * antes perdía la ventana de la tarde porque se mandaba únicamente la primera.
 */
export interface VentanaPedido {
  pedido_id: string;
  franjas: Array<{ inicio: string; fin: string }>;
}

/** Barrida asignada a un pedido (ver src/utils/barridas.ts). */
export interface BarridaPedido {
  pedido_id: string;
  barrida: Barrida;
}

/**
 * Horario que manda para rutear.
 *
 * `horarios_atencion` es el canónico desde la mig 140: es el que los
 * preventistas cargan y el único que tienen permiso de escribir.
 * `horario_entrega` quedó deprecada pero se respeta si alguien la cargó,
 * porque "cuándo recibe mercadería" es más específico que "cuándo abre".
 */
export function horarioParaRutear(cliente?: Partial<ClienteDB> | null): string | null {
  const entrega = cliente?.horario_entrega;
  if (entrega && parsearFranjas(entrega).length > 0) return entrega;
  return cliente?.horarios_atencion ?? null;
}

/**
 * Deriva ventanas horarias y barridas de los pedidos a rutear.
 *
 * Los pedidos sin horario utilizable no aportan ventana (quedan flexibles) y
 * caen en la barrida 4 (ver src/utils/barridas.ts).
 */
export function derivarVentanasYBarridas(
  pedidos: PedidoDB[],
): { ventanas: VentanaPedido[]; barridas: BarridaPedido[] } {
  const ventanas: VentanaPedido[] = [];
  const barridas: BarridaPedido[] = [];
  // La barrida que viaja es la efectiva: el vecino de un bloque anterior se
  // adelanta (ver absorberVecinos). Las ventanas siguen siendo las propias.
  const efectivas = barridasEfectivas(pedidos, p => horarioParaRutear(p.cliente));

  for (const p of pedidos) {
    const propia = clasificarBarrida(horarioParaRutear(p.cliente));
    const franjas = propia.ventanas;
    const barrida = efectivas.get(String(p.id)) ?? propia.barrida;
    barridas.push({ pedido_id: String(p.id), barrida });
    if (franjas.length > 0) {
      ventanas.push({
        pedido_id: String(p.id),
        franjas: franjas.map(f => ({ inicio: f.apertura, fin: f.cierre })),
      });
    }
  }

  return { ventanas, barridas };
}

// === Split multi-repartidor ===

/** Repartidor disponible + sus parámetros para el split. */
export interface RepartidorParam {
  transportista_id: string;
  /** Tope de paradas (loadLimit). Vacío = sin tope. */
  max_paradas?: number | null;
  /** Zonas que prefiere (zona_id). Sesgo soft hacia este chofer. */
  zonas_preferidas?: number[] | null;
}

/** Ruta optimizada de un repartidor (devuelta por el modo multi). */
export interface RutaPorRepartidor {
  transportista_id: string;
  total_pedidos: number;
  orden_optimizado: OrdenOptimizadoItem[];
  polylines?: string[];
  distancia_total?: number;
  duracion_total?: number;
  distancia_formato?: string;
  duracion_formato?: string;
}

export interface RutaMultiVehiculoResponse {
  success?: boolean;
  recorridos: RutaPorRepartidor[];
  pedidos_sin_coordenadas?: number;
  pedidos_sin_coordenadas_ids?: string[];
  skipped?: string[];
  error?: string;
  mensaje?: string;
}

/** Ancla temporal de la ruta: cuándo sale el camión y cuándo termina el reparto. */
export interface OptsTiempo {
  fecha?: string;
  horaInicio?: string;
  horaFin?: string;
}

export interface OptimizarRutaRequestBody {
  transportista_id: string;
  deposito_lat: number;
  deposito_lng: number;
  /** Punto de llegada opcional: si no viene, la ruta termina en el depósito. */
  destino_lat?: number | null;
  destino_lng?: number | null;
  pedidos: PedidoParaOptimizar[];
  /** Fecha de entrega "YYYY-MM-DD" + hora de inicio "HH:MM": ancla temporal para
   *  respetar ventanas horarias (solo optimizeTours; el fallback las ignora). */
  fecha?: string;
  hora_inicio?: string;
  /** "HH:MM" en que termina el reparto: descarta las franjas del cliente que
   *  arrancan después. Sin esto la edge lo deriva de hora_inicio. */
  hora_fin?: string;
  /** Ventanas por pedido (del horario del cliente). Solo se respetan con optimizeTours. */
  ventanas?: VentanaPedido[];
  /** Barrida por pedido: hace que el orden entre bloques sea duro. */
  barridas?: BarridaPedido[];
}

export interface UseOptimizarRutaReturn {
  loading: boolean;
  rutaOptimizada: RutaOptimizadaResponse | null;
  error: string | null;
  optimizarRuta: (transportistaId: string, pedidos?: PedidoDB[], deposito?: DepositoCoords, destino?: DepositoCoords | null, opts?: OptsTiempo) => Promise<RutaOptimizadaResponse | null>;
  /** Split multi-repartidor: divide los pedidos en N recorridos optimizados. */
  optimizarRutaMulti: (repartidores: RepartidorParam[], pedidos?: PedidoDB[], deposito?: DepositoCoords, destino?: DepositoCoords | null, opts?: OptsTiempo) => Promise<RutaMultiVehiculoResponse | null>;
  /** La ruta que se muestra como guardada la publica quien la guarda, cuando el
   *  guardado terminó bien (03-2): el modal prende «Ruta guardada» y los botones de
   *  imprimir con ella, y el optimizador contesta antes de que se guarde nada.
   *  Lleva además las paradas sin coordenadas, que el optimizador no devuelve. */
  setRutaOptimizada: Dispatch<SetStateAction<RutaOptimizadaResponse | null>>;
  limpiarRuta: () => void;
}

// ============================================================================
// CONSTANTS
// ============================================================================

// Coordenadas del depósito por defecto (se pueden configurar)
const DEPOSITO_DEFAULT: DepositoCoords = {
  lat: -26.8241,
  lng: -65.2226
};

/**
 * Tope de espera del navegador, por encima de los 150 s en que la plataforma corta la función:
 * no le corta la ruta a nadie, y si la respuesta no llega nunca (la señal se cayó a mitad de
 * camino) la pantalla no queda en «Optimizando…» para siempre. El límite que importa es el de
 * cada llamada a Google, en la función (`optimizar-ruta/plazos.ts`).
 */
const ESPERA_MAXIMA_MS = 160_000;

const TEXTOS_ERROR = {
  sinRespuesta: 'No hubo respuesta del optimizador de rutas. Revisá la conexión y probá de nuevo.',
  generico: 'No se pudo optimizar la ruta. Probá de nuevo en un minuto.',
};

// Clave para localStorage
const DEPOSITO_STORAGE_KEY = 'distribuidora_deposito_coords';

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Obtiene las coordenadas del depósito desde localStorage o usa las por defecto.
 * @deprecated El depósito vive en la DB por sucursal (mig 082). Usar
 * `useDepositoCoords()` de hooks/queries. Esto queda solo como fallback puro.
 */
export const getDepositoCoords = (): DepositoCoords => {
  try {
    const stored = localStorage.getItem(DEPOSITO_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<DepositoCoords>;
      if (parsed.lat && parsed.lng) {
        return { lat: parsed.lat, lng: parsed.lng };
      }
    }
  } catch {
    // Error leyendo coordenadas, usar default
  }
  return DEPOSITO_DEFAULT;
};

/**
 * Guarda las coordenadas del depósito en localStorage
 */
export const setDepositoCoords = (lat: number, lng: number): boolean => {
  try {
    localStorage.setItem(DEPOSITO_STORAGE_KEY, JSON.stringify({ lat, lng }));
    return true;
  } catch {
    return false;
  }
};

// ============================================================================
// HOOK
// ============================================================================

/**
 * Hook para optimizar rutas de entrega con la Edge Function `optimizar-ruta`
 */
export function useOptimizarRuta(): UseOptimizarRutaReturn {
  const [loading, setLoading] = useState<boolean>(false);
  const [rutaOptimizada, setRutaOptimizada] = useState<RutaOptimizadaResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  /**
   * Optimiza la ruta de entregas para un transportista
   * @param transportistaId - UUID del transportista
   * @param pedidos - Array de pedidos con datos del cliente (incluyendo coordenadas)
   * @returns Datos de la ruta optimizada o null si hay error. No la publica en
   *   `rutaOptimizada`: todavía no está guardada (03-2).
   */
  const optimizarRuta = useCallback(async (
    transportistaId: string,
    pedidos: PedidoDB[] = [],
    deposito?: DepositoCoords,
    destino?: DepositoCoords | null,
    opts?: OptsTiempo
  ): Promise<RutaOptimizadaResponse | null> => {
    if (!transportistaId) {
      setError('Debes seleccionar un transportista');
      return null;
    }

    // El caller (modal de rutas) ya pasa los pedidos curados a rutear (pool
    // pendiente/en_preparacion + paradas de la ruta a editar). Acá solo se exige
    // que tengan coordenadas. NOTA: NO filtrar por estado/transportista — con la
    // unificación (un solo "Armar ruta del día") los pedidos nuevos vienen sin
    // transportista y en pendiente/en_preparacion; filtrar por 'asignado' los
    // dejaba a todos afuera.
    const pedidosConCoordenadas: PedidoParaOptimizar[] = pedidos
      .filter((p): p is PedidoDB & { cliente: ClienteDB & { latitud: number; longitud: number } } =>
        p.cliente?.latitud != null &&
        p.cliente?.longitud != null
      )
      .map(p => ({
        pedido_id: p.id,
        cliente_id: p.cliente_id,
        cliente_nombre: p.cliente?.nombre_fantasia || 'Sin nombre',
        direccion: p.cliente?.direccion || '',
        latitud: p.cliente.latitud,
        longitud: p.cliente.longitud
      }));

    // Ventanas horarias + barrida por pedido, desde el horario del cliente.
    // Sin horario utilizable: el pedido queda flexible y va a la barrida 4.
    const { ventanas, barridas } = derivarVentanasYBarridas(pedidos);

    if (pedidosConCoordenadas.length === 0) {
      return {
        success: true,
        total_pedidos: 0,
        mensaje: 'No hay pedidos con coordenadas para optimizar'
      };
    }

    setLoading(true);
    setError(null);

    // Depósito: lo provee el caller desde la DB (useDepositoCoords). Fallback
    // al default si no se pasó (compat) — pero el caller debe pasarlo para que
    // optimización y mapa usen la MISMA fuente.
    const dep = deposito ?? getDepositoCoords();

    const requestBody: OptimizarRutaRequestBody = {
      transportista_id: transportistaId,
      deposito_lat: dep.lat,
      deposito_lng: dep.lng,
      destino_lat: destino?.lat ?? null,
      destino_lng: destino?.lng ?? null,
      pedidos: pedidosConCoordenadas,
      fecha: opts?.fecha,
      hora_inicio: opts?.horaInicio,
      hora_fin: opts?.horaFin,
      ventanas: ventanas.length > 0 ? ventanas : undefined,
      barridas: barridas.length > 0 ? barridas : undefined
    };

    try {
      // Camino principal: Edge Function `optimizar-ruta`. La API key de
      // Google es secret del servidor y la plataforma valida el JWT.
      const { data: fnData, error: fnError } = await supabase.functions.invoke(
        'optimizar-ruta',
        { body: requestBody, timeout: ESPERA_MAXIMA_MS }
      );
      if (fnError || !fnData) {
        setError(await mensajeErrorFuncion(fnError, TEXTOS_ERROR));
        return null;
      }
      const data = fnData as RutaOptimizadaResponse;

      // Verificar si la respuesta indica error de negocio
      if (data.error) {
        setError(data.mensaje || data.error);
        return null;
      }

      // Verificar si no hay pedidos
      if (data.total_pedidos === 0 || !data.orden_optimizado) {
        return {
          success: true,
          total_pedidos: 0,
          mensaje: 'No hay pedidos asignados a este transportista'
        };
      }

      return data;

    } catch (err) {
      setError(await mensajeErrorFuncion(err, TEXTOS_ERROR));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Optimización multi-repartidor: divide los pedidos seleccionados en N
   * recorridos (uno por chofer). Devuelve un recorrido por repartidor con su
   * orden_optimizado y polylines. NO toca `rutaOptimizada` (shape distinto): el
   * caller maneja el resultado por chofer. Los pedidos sin coordenadas no entran
   * (el caller los reparte) y se devuelven en pedidos_sin_coordenadas_ids.
   */
  const optimizarRutaMulti = useCallback(async (
    repartidores: RepartidorParam[],
    pedidos: PedidoDB[] = [],
    deposito?: DepositoCoords,
    destino?: DepositoCoords | null,
    opts?: OptsTiempo
  ): Promise<RutaMultiVehiculoResponse | null> => {
    if (!repartidores.length) {
      setError('Elegí al menos un repartidor');
      return null;
    }

    const pedidosConCoordenadas = pedidos
      .filter((p): p is PedidoDB & { cliente: ClienteDB & { latitud: number; longitud: number } } =>
        p.cliente?.latitud != null && p.cliente?.longitud != null
      )
      .map(p => ({
        pedido_id: p.id,
        cliente_id: p.cliente_id,
        cliente_nombre: p.cliente?.nombre_fantasia || 'Sin nombre',
        direccion: p.cliente?.direccion || '',
        latitud: p.cliente.latitud,
        longitud: p.cliente.longitud,
        // zona_id del cliente (para el sesgo por zona). Puede no venir.
        zona_id: p.cliente?.zona_id != null ? Number(p.cliente.zona_id) : null,
      }));

    const { ventanas, barridas } = derivarVentanasYBarridas(pedidos);

    if (pedidosConCoordenadas.length === 0) {
      return {
        success: true,
        recorridos: [],
        pedidos_sin_coordenadas: pedidos.length,
        mensaje: 'No hay pedidos con coordenadas para optimizar',
      };
    }

    setLoading(true);
    setError(null);

    const dep = deposito ?? getDepositoCoords();
    const body = {
      deposito_lat: dep.lat,
      deposito_lng: dep.lng,
      destino_lat: destino?.lat ?? null,
      destino_lng: destino?.lng ?? null,
      pedidos: pedidosConCoordenadas,
      fecha: opts?.fecha,
      hora_inicio: opts?.horaInicio,
      hora_fin: opts?.horaFin,
      ventanas: ventanas.length > 0 ? ventanas : undefined,
      barridas: barridas.length > 0 ? barridas : undefined,
      repartidores,
    };

    try {
      const { data: fnData, error: fnError } = await supabase.functions.invoke(
        'optimizar-ruta',
        { body, timeout: ESPERA_MAXIMA_MS }
      );
      if (fnError) {
        setError(await mensajeErrorFuncion(fnError, TEXTOS_ERROR));
        return null;
      }
      const data = fnData as RutaMultiVehiculoResponse;
      if (data?.error) {
        setError(data.mensaje || data.error);
        return null;
      }
      return data;
    } catch (err) {
      setError(await mensajeErrorFuncion(err, TEXTOS_ERROR));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Limpia los datos de la ruta optimizada
   */
  const limpiarRuta = useCallback((): void => {
    setRutaOptimizada(null);
    setError(null);
  }, []);

  return {
    loading,
    rutaOptimizada,
    error,
    optimizarRuta,
    optimizarRutaMulti,
    setRutaOptimizada,
    limpiarRuta
  };
}

/**
 * Configuración del depósito (exportada para uso en otros componentes)
 */
export const DEPOSITO_CONFIG: DepositoCoords = DEPOSITO_DEFAULT;
