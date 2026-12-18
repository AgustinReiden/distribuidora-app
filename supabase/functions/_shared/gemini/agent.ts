// Loop principal del agente Gemini. Phase 3 task 3.2.
//
// Conecta:
//   * `callGemini` (cliente low-level, task 3.1).
//   * `getSystemPrompt(rol)` (prompts por rol, task 3.1).
//   * Tool registry (`getToolsForRole`, `invokeTool`).
//   * Memoria conversacional (`loadConversation`, `saveConversation`).
//   * Audit log (logEvent → bot_audit_log).
//
// Diseño:
//   * Loop tope MAX_TOOL_ITERATIONS=5: cada iteración emite UN llamado a
//     Gemini, ejecuta TODAS las function calls que vinieron en la respuesta
//     (Gemini puede emitir varias paralelas), y vuelve a llamar al modelo
//     con los resultados.
//   * El loop termina cuando: (a) Gemini responde con texto y ningún
//     functionCall → respuesta final; (b) safety block / no candidato →
//     fallback; (c) se agota el cap → fallback "tu pedido es complejo...".
//   * El history se construye incrementalmente. NO se persiste turno a turno
//     dentro del loop — solo al finalizar (con truncate). Esto evita que un
//     crash a medio loop deje un history corrupto.
//   * Audit: tipo='respuesta' al emitir texto final; tipo='error' en
//     hit-max-iterations o safety block. Las tool calls individuales auditan
//     dentro de `invokeTool` (registry).
//
// Lo que NO hace este módulo:
//   * sendMessage a Telegram. El caller (handlers.ts) decide cómo entregar.
//   * Comandos slash: el router los intercepta antes.
//   * Streaming: solo non-streaming en este task.

import type { SupabaseClient } from "@supabase/supabase-js";
import { type BotUser, rolesDe } from "../types.ts";
import type { GeminiContent } from "./types.ts";
import { isFunctionCallPart, isTextPart } from "./types.ts";
import { generar } from "../llm/index.ts";
import { modeloActivo } from "../llm/modelo.ts";
import {
  decidirModelo,
  estadoPresupuesto,
  MENSAJE_SOLO_BOTONES,
  MENSAJE_SOLO_BOTONES_CHAT,
  registrarCosto,
} from "../llm/presupuesto.ts";
import { LLM_TIMEOUT_MS, TURNO_AGENTE_MS, TURNO_MINIMO_VUELTA_MS } from "../plazos.ts";
import { getSystemPrompt } from "./prompts/base.ts";
import type { SucursalContext } from "./prompts/base.ts";
import { toolsToGeminiDeclarations, toolsVisiblesParaModelo } from "./schema.ts";
import { getTool, getToolsForRole, invokeTool } from "../tools/registry.ts";
import { logEvent } from "../audit.ts";
import { identidadDe, loadConversation, saveConversation } from "./memory.ts";
import {
  appendFunctionResponses,
  appendModelParts,
  appendUserText,
} from "./history-mapper.ts";
import type { ToolContext, ToolResult } from "../tools/base.ts";
import { aplicarCorteDatos, extraerCorte } from "./corte-datos.ts";
import { neutralizarUrls, respuestaDeTool } from "./datos-de-tools.ts";

/**
 * Cap del loop de tool-calls. Configurable via env var `BOT_MAX_TOOL_ITERATIONS`
 * (entero entre 1 y 20). Default 8 — sube de 5 para acomodar flujos multi-tool
 * que ahora son explícitos en los prompts (listar_categorias →
 * productos_por_categoria → eventual fallback con sinónimo). Bajo enough
 * para que un loop infinito del modelo no explote latencia ni costo.
 */
function getMaxToolIterations(): number {
  const raw = Deno.env.get("BOT_MAX_TOOL_ITERATIONS");
  if (!raw) return 8;
  const n = parseInt(raw, 10);
  // Out-of-range / NaN → default. No queremos que un typo en el secret deje
  // el bot con MAX=0 (no responde) o MAX=1000 (loops gigantes).
  if (!Number.isFinite(n) || n < 1 || n > 20) return 8;
  return n;
}

const MAX_TOOL_ITERATIONS = getMaxToolIterations();

/**
 * Helper centralizado para persistir el history conversacional. Si el upsert
 * falla (network down, RLS reject, lo que sea), no abortamos la respuesta al
 * usuario — pero queremos visibilidad: escribimos un audit row con
 * `tipo='error'` y `resultado_meta.save_failed=true`. El audit row tampoco
 * aborta si falla (el catch al final lo suprime) — preferimos un audit
 * perdido a perder la respuesta al usuario.
 */
async function persistOrAudit(
  supabase: SupabaseClient,
  telegram_user_id: number,
  user: BotUser,
  history: GeminiContent[],
  context: string,
): Promise<void> {
  const { perfil_id, rol } = user;
  try {
    await saveConversation(supabase, telegram_user_id, history, identidadDe(user));
  } catch (err) {
    console.error(`[runAgent] saveConversation (${context}):`, err);
    await logEvent({
      telegram_user_id,
      perfil_id,
      rol,
      tipo: "error",
      resultado_meta: {
        save_failed: true,
        context,
        error: err instanceof Error ? err.message : String(err),
      },
    }).catch(() => {});
  }
}

export interface RunAgentOptions {
  supabase: SupabaseClient;
  /** Bot user vinculado (rol resuelto, sucursal_id, perfil_id). */
  user: BotUser;
  telegram_user_id: number;
  /** Texto crudo del usuario (post-trim recomendado, no es comando). */
  userMessage: string;
  /**
   * Si true, no carga ni persiste en `bot_conversaciones`. Útil para tests
   * unitarios y para invocaciones one-shot futuras (ej: webhook interno
   * que no debería contaminar la memoria del usuario).
   */
  ephemeral?: boolean;
  /**
   * Modelo a usar en este turno, salteando el techo de gasto. Sólo para la
   * evaluación (#979): compara modelos con las mismas preguntas y no suma su
   * costo al presupuesto del bot.
   */
  modelo?: string;
  /** Devuelve también el resultado de cada herramienta (la evaluación lo usa). */
  capturarResultados?: boolean;
  /** Bot-B13: plazo del turno entero, en ms. Default TURNO_AGENTE_MS (los tests lo achican). */
  turnoMs?: number;
  /**
   * Bot-B13: el plazo absoluto (ms de Date.now()) del update que trae este
   * mensaje, puesto al entrar el request. Gana sobre `turnoMs`: el turno no
   * arranca un plazo nuevo después de transcribir un audio.
   */
  vence?: number;
}

/** Una llamada a herramienta del turno, para la evaluación y el registro. */
export interface ToolCallRegistrada {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** Sólo con `capturarResultados`. */
  data?: unknown;
}

/**
 * Lista de items "interactables" extraída de la última tool call relevante
 * del turno. El handler la usa para armar un inline keyboard que adjunta
 * a result.text — así las respuestas NL del LLM también tienen botones,
 * matching la UX de los slash commands.
 *
 * Se popula con la ÚLTIMA tool call cuyo result devolvió una lista con
 * IDs + nombres. Si una tool posterior devuelve otra lista, sobreescribe
 * (vale la más reciente — es la que probablemente esté más relacionada
 * con el texto final del LLM).
 */
export type InteractableContext =
  | { kind: "clientes"; items: Array<{ id: number; nombre: string }> }
  | { kind: "productos"; items: Array<{ id: number; nombre: string }> }
  | {
    kind: "pedido_confirmacion";
    confirmacion_id: string;
    total: number;
    cliente_nombre: string;
  };

export interface RunAgentResult {
  /** Texto final que el caller debe mandar al usuario. */
  text: string;
  /** Cantidad total de tool calls ejecutadas (sumadas de todos los rounds). */
  toolCallsCount: number;
  /** Cuántas iteraciones del loop se ejecutaron (1..MAX). */
  iterations: number;
  /** finishReason de la última respuesta de Gemini ("STOP", "SAFETY", etc). */
  finishReason: string;
  /** Tokens totales (sumados de todas las llamadas a Gemini en el loop). */
  totalTokens: number;
  /** True si terminó por hit del cap MAX_TOOL_ITERATIONS sin respuesta final. */
  hitMaxIterations: boolean;
  /** Última tool call que devolvió una lista de items con IDs.
   *  El handler arma un inline keyboard a partir de esto. */
  interactableContext?: InteractableContext;
  /** Modelo que contestó (puede ser el barato si el mes se agotó). */
  modelo: string;
  /** Lo que costó el turno, en USD (suma de todas las vueltas del loop). */
  costoUsd: number;
  /** Cada llamada a herramienta, en orden. */
  toolCalls: ToolCallRegistrada[];
}

/**
 * Extrae el `InteractableContext` correspondiente al output de una tool.
 * Cubre las tools que retornan listas con IDs + nombres. Para tools que
 * retornan single-items (ficha_cliente, ficha_producto), retorna undefined
 * — un keyboard de un solo botón sería ruido.
 */
function extractInteractableContext(
  name: string,
  data: unknown,
): InteractableContext | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;

  // Limit a 10 items para evitar mensajes con keyboards gigantes.
  const TAKE = 10;

  const mapClientes = (
    arr: unknown[],
    idKey: string,
  ): InteractableContext | undefined => {
    const items = arr
      .slice(0, TAKE)
      .map((c) => {
        const r = c as Record<string, unknown>;
        const id = Number(r[idKey]);
        const nombre = typeof r.nombre === "string" ? r.nombre : "";
        return Number.isFinite(id) && id > 0 && nombre.length > 0
          ? { id, nombre }
          : null;
      })
      .filter((x): x is { id: number; nombre: string } => x !== null);
    return items.length > 0 ? { kind: "clientes", items } : undefined;
  };

  const mapProductos = (
    arr: unknown[],
  ): InteractableContext | undefined => {
    const items = arr
      .slice(0, TAKE)
      .map((p) => {
        const r = p as Record<string, unknown>;
        const id = Number(r.id);
        const nombre = typeof r.nombre === "string" ? r.nombre : "";
        return Number.isFinite(id) && id > 0 && nombre.length > 0
          ? { id, nombre }
          : null;
      })
      .filter((x): x is { id: number; nombre: string } => x !== null);
    return items.length > 0 ? { kind: "productos", items } : undefined;
  };

  switch (name) {
    case "buscar_cliente":
    case "mis_clientes":
      return Array.isArray(d.clientes) ? mapClientes(d.clientes, "id") : undefined;
    case "clientes_atrasados":
    case "ranking_clientes":
      // Usan `cliente_id` como key, no `id`.
      return Array.isArray(d.clientes) ? mapClientes(d.clientes, "cliente_id") : undefined;
    case "buscar_producto":
    case "productos_por_categoria":
    case "stock_y_ventas":
    case "productos_sin_venta_con_stock":
      return Array.isArray(d.productos) ? mapProductos(d.productos) : undefined;
    case "previsualizar_pedido": {
      // El resultado tiene confirmacion_id + cliente.nombre + total. Si esos
      // 3 están, armamos el keyboard de Confirmar/Cancelar.
      const confirmId = typeof d.confirmacion_id === "string" ? d.confirmacion_id : null;
      // Bot-B16: lo que se cobra, con el envío si lo hay (lo que muestra el botón).
      const total = Number(d.total_a_pagar ?? d.total ?? 0);
      const cliente = d.cliente as { nombre?: string } | undefined;
      const nombre = cliente?.nombre?.toString().trim() ?? "";
      if (!confirmId || !Number.isFinite(total) || nombre.length === 0) {
        return undefined;
      }
      return {
        kind: "pedido_confirmacion",
        confirmacion_id: confirmId,
        total,
        cliente_nombre: nombre,
      };
    }
    default:
      return undefined;
  }
}

/**
 * Ejecuta un turno conversacional completo:
 *   user message → (tool call / response loop) → texto final.
 *
 * Nunca propaga excepciones del modelo o de las tools — siempre retorna un
 * RunAgentResult con texto user-friendly. Excepciones de infraestructura
 * (Gemini API down con todos los retries fallando, p.ej.) sí se propagan; el
 * caller decide qué hacer.
 */
export async function runAgent(opts: RunAgentOptions): Promise<RunAgentResult> {
  const { supabase, user, telegram_user_id, userMessage, ephemeral } = opts;
  // Bot-B13: el turno tiene su plazo, más corto que el de la plataforma. Vencido,
  // se corta como cualquier otro final: se suma lo gastado y se contesta.
  const vence = opts.vence ?? Date.now() + (opts.turnoMs ?? TURNO_AGENTE_MS);

  // 0. Qué modelo contesta. Con `modelo` explícito (la evaluación) no se mira
  // ni se suma el techo; en modo ephemeral (tests) tampoco.
  const usaPresupuesto = !ephemeral && !opts.modelo;
  let modelo = opts.modelo ?? modeloActivo();
  let degradado = false;
  if (usaPresupuesto) {
    // Bot-B10: el estado del mes y el de este chat (su parte del techo).
    const decision = decidirModelo(await estadoPresupuesto(supabase, telegram_user_id));
    if (decision.modo === "solo_botones") {
      const texto = decision.porChat ? MENSAJE_SOLO_BOTONES_CHAT : MENSAJE_SOLO_BOTONES;
      await logEvent({
        telegram_user_id,
        perfil_id: user.perfil_id,
        rol: user.rol,
        tipo: "respuesta",
        texto_bot: texto,
        resultado_meta: { presupuesto_agotado: true, solo_botones: true, por_chat: decision.porChat || undefined },
      }).catch(() => {});
      return {
        text: texto,
        toolCallsCount: 0,
        iterations: 0,
        finishReason: "PRESUPUESTO_AGOTADO",
        totalTokens: 0,
        hitMaxIterations: false,
        modelo: "",
        costoUsd: 0,
        toolCalls: [],
      };
    }
    modelo = decision.modelo;
    degradado = decision.degradado;
  }
  let costoTotal = 0;
  let llamadasModelo = 0;
  const toolCallsRegistradas: ToolCallRegistrada[] = [];
  // Antes de devolver: sumar el costo del turno al mes. Una sola vez por
  // turno, en todos los caminos de salida.
  const cerrarCosto = async (): Promise<void> => {
    if (usaPresupuesto) await registrarCosto(supabase, costoTotal, llamadasModelo, telegram_user_id);
  };
  const metaCosto = () => ({
    modelo,
    costo_usd: Number(costoTotal.toFixed(6)),
    degradado: degradado || undefined,
  });

  // 1. Cargar history previo (skip en modo ephemeral).
  const history0: GeminiContent[] = ephemeral
    ? []
    : await loadConversation(supabase, telegram_user_id, identidadDe(user));

  // 2. System prompt + tools del rol.
  // De que sucursal son los numeros que va a dar. Con una sola asignada esto
  // es ruido; con dos, es la diferencia entre un dato y un dato equivocado que
  // parece correcto.
  const systemPrompt = await getSystemPrompt(
    user.rol,
    await resolverContextoSucursal(supabase, user),
    rolesDe(user),
  );
  const allTools = getToolsForRole(rolesDe(user));
  // crear_pedido (y cualquier otra write tool con ocultaAlModelo) queda
  // registrada para invokeTool() pero no se ofrece como opción a Gemini: el
  // único disparador válido es el callback del botón "Confirmar".
  const toolDecls = toolsToGeminiDeclarations(toolsVisiblesParaModelo(allTools));

  // 3. ToolContext para invokeTool.
  const toolCtx: ToolContext = {
    perfil_id: user.perfil_id,
    rol: user.rol,
    roles: rolesDe(user),
    telegram_user_id,
    sucursal_id: user.sucursal_id,
    supabase,
  };

  // 4. Append del user message al history.
  let history = appendUserText(history0, userMessage);

  let toolCallsCount = 0;
  let totalTokens = 0;
  let lastFinishReason = "UNKNOWN";
  // Última tool call que devolvió una lista interactable. Se sobreescribe
  // si una tool posterior emite otra (vale la más reciente).
  let lastInteractableContext: InteractableContext | undefined;
  // `consulta_realizada_at` de la última tool de este turno que lo devolvió.
  // Es lo único que puede terminar en la línea "🕒 Datos al" (#971).
  let corteDatos: string | undefined;

  let plazoVencido = false;
  let vueltas = 0;
  for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter++) {
    // Bot-B13: sin tiempo para otra vuelta, se corta acá (abajo, con el
    // mensaje del plazo). Cada llamada al modelo tiene como plazo lo que queda.
    const resta = vence - Date.now();
    if (resta < TURNO_MINIMO_VUELTA_MS) {
      plazoVencido = true;
      break;
    }
    vueltas = iter + 1;
    // Si el modelo falla del todo (la API caída después de los reintentos),
    // lo que ya se gastó en este turno igual se suma antes de propagar.
    let gen;
    try {
      gen = await generar({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: history,
        tools: toolDecls.length > 0
          ? [{ function_declarations: toolDecls }]
          : undefined,
        tool_config: toolDecls.length > 0
          ? { function_calling_config: { mode: "AUTO" } }
          : undefined,
        generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
      }, { modelo, razonamientoAcotado: true, timeoutMs: Math.min(LLM_TIMEOUT_MS, resta), vence });
    } catch (err) {
      await cerrarCosto();
      throw err;
    }
    const response = gen.response;
    costoTotal += gen.costoUsd;
    llamadasModelo++;

    totalTokens += response.usageMetadata?.totalTokenCount ?? 0;

    const candidate = response.candidates?.[0];
    if (!candidate) {
      // Sin candidato — bloqueo de safety, RECITATION, u otro motivo.
      const blockReason = response.promptFeedback?.blockReason ?? "no_candidate";
      lastFinishReason = blockReason;
      const fallback =
        "No pude procesar tu mensaje en este momento. Probá reformular o usá /ayuda.";

      // No appendeamos el fallback al history — un user puede reintentar y
      // queremos que el siguiente turn no tenga "model: <fallback>" que
      // contamine la respuesta.
      if (!ephemeral) {
        await persistOrAudit(
          supabase,
          telegram_user_id,
          user,
          history,
          "block-path",
        );
      }
      await logEvent({
        telegram_user_id,
        perfil_id: user.perfil_id,
        rol: user.rol,
        tipo: "respuesta",
        texto_bot: fallback,
        resultado_meta: {
          gemini: true,
          blocked: blockReason,
          totalTokens,
          ...metaCosto(),
          iterations: iter + 1,
        },
      }).catch(() => {});

      await cerrarCosto();
      return {
        text: fallback,
        toolCallsCount,
        iterations: iter + 1,
        finishReason: blockReason,
        totalTokens,
        hitMaxIterations: false,
        modelo,
        costoUsd: costoTotal,
        toolCalls: toolCallsRegistradas,
      };
    }

    lastFinishReason = candidate.finishReason ?? "UNKNOWN";
    const parts = candidate.content?.parts ?? [];

    // Append de las parts del modelo al history (preservamos lo que Gemini
    // emitió tal cual, incluyendo functionCall + text mezclados).
    history = appendModelParts(history, parts);

    // ¿Hay function calls?
    const fnCalls = parts.filter(isFunctionCallPart);
    if (fnCalls.length === 0) {
      // Respuesta final con texto.
      const textParts = parts
        .filter(isTextPart)
        .map((p) => p.text)
        .join("");
      // MALFORMED_FUNCTION_CALL: Gemini intentó emitir un function call
      // pero el JSON no validó contra el schema. Suele pasar cuando el
      // modelo no puede resolver un argumento (ej: "ayer" sin saber la
      // fecha). Damos un mensaje accionable en vez del fallback genérico.
      const isMalformed = lastFinishReason === "MALFORMED_FUNCTION_CALL";
      // SILENT STOP: Gemini terminó "limpio" (STOP) pero sin emitir tools
      // ni texto. Suele pasar con thinking on cuando el modelo "se queda"
      // sin patrón claro. Pasa cuando el prompt no tiene ejemplo del flujo
      // que necesita encadenar — distinto al fallback genérico para visibilidad.
      const isSilentStop = lastFinishReason === "STOP" &&
        textParts.trim().length === 0;
      const fallback = isMalformed
        ? "No logré armar la consulta correctamente. ¿Podés ser más específico con el período (ej: 'ventas del 15 al 22 de abril') o el dato que querés ver?"
        : isSilentStop
        ? "No estoy seguro qué consulta hacer para esto. ¿Podés agregar un poco más de contexto (cliente, producto, período)?"
        : "No pude generar una respuesta. Probá reformular.";
      // H4 de #1801: sin links fuera de la lista corta (datos-de-tools.ts).
      let text = textParts.trim().length > 0
        ? neutralizarUrls(aplicarCorteDatos(textParts, corteDatos))
        : fallback;

      // Si Gemini cortó por límite de tokens, avisamos al usuario para que
      // sepa que la respuesta puede estar incompleta y pueda pedir más detalle.
      // El sufijo va en italics MarkdownV2 — pero como el resto del texto va
      // sin parse_mode (handlers.ts manda plain), el `_` se ve como subrayado
      // visual sin romper nada.
      if (lastFinishReason === "MAX_TOKENS") {
        text +=
          "\n\n_(Respuesta truncada — pedí más detalle si querés profundizar.)_";
      }

      if (!ephemeral) {
        await persistOrAudit(
          supabase,
          telegram_user_id,
          user,
          history,
          "text-path",
        );
      }
      await logEvent({
        telegram_user_id,
        perfil_id: user.perfil_id,
        rol: user.rol,
        tipo: "respuesta",
        texto_bot: text,
        resultado_meta: {
          gemini: true,
          totalTokens,
          ...metaCosto(),
          iterations: iter + 1,
          toolCallsCount,
          finishReason: lastFinishReason,
          malformed: isMalformed || undefined,
          silent_stop: isSilentStop || undefined,
        },
      }).catch(() => {});

      await cerrarCosto();
      return {
        text,
        toolCallsCount,
        iterations: iter + 1,
        finishReason: lastFinishReason,
        totalTokens,
        hitMaxIterations: false,
        interactableContext: lastInteractableContext,
        modelo,
        costoUsd: costoTotal,
        toolCalls: toolCallsRegistradas,
      };
    }

    // Hay function calls — ejecutamos TODAS y appendeamos resultados.
    // Ejecutamos las tool calls en paralelo. invokeTool nunca propaga
    // excepciones (las traduce a {ok:false}), así que un tool fallido no
    // aborta los otros. El orden del map preserva el orden del append al
    // history para coherencia con el orden en que Gemini las emitió.
    const results = await Promise.all(
      fnCalls.map(async (fc): Promise<{ name: string; result: ToolResult }> => {
        const { name, args } = fc.functionCall;
        // Defensa en profundidad: aunque no se declaró a Gemini (ver
        // toolsVisiblesParaModelo), si el modelo igual emite el nombre de
        // una tool ocultaAlModelo, no la ejecutamos desde acá — su único
        // disparador válido es el callback de un botón (invokeTool directo).
        const tool = getTool(name);
        if (tool?.ocultaAlModelo) {
          return { name, result: { ok: false, error: "tool_no_invocable_por_el_modelo" } };
        }
        const result = await invokeTool(name, args, toolCtx);
        return { name, result };
      }),
    );
    toolCallsCount += fnCalls.length;
    // TODAS las respuestas de esta vuelta van en UN solo turno, en el orden de
    // las llamadas. Gemini 3.x exige que las respuestas a llamadas paralelas
    // vayan juntas (la firma de razonamiento queda en el turno del modelo, que
    // no se toca); 2.5 acepta las dos formas.
    history = appendFunctionResponses(
      history,
      // H4 de #1801: rotulado como datos, con cada texto limpio y recortado.
      results.map(({ name, result }) => ({ name, response: respuestaDeTool(result) })),
    );
    results.forEach(({ name, result }, i) => {
      toolCallsRegistradas.push({
        name,
        args: fnCalls[i].functionCall.args ?? {},
        ok: result.ok,
        data: opts.capturarResultados && result.ok ? result.data : undefined,
      });
    });
    for (const { name, result } of results) {
      // Si la tool devolvió un result OK con shape de lista interactable,
      // lo guardamos para que el handler arme un keyboard al final.
      if (result.ok) {
        const ctx = extractInteractableContext(name, result.data);
        if (ctx) lastInteractableContext = ctx;
        corteDatos = extraerCorte(result.data) ?? corteDatos;
      }
    }
    // Loop sigue: el próximo callGemini verá los functionResponse que acabamos
    // de appendear y decidirá si emitir texto final o más function calls.
  }

  // Hit MAX_TOOL_ITERATIONS sin respuesta final, o se venció el plazo del turno.
  const fallback = plazoVencido
    ? "Tardé demasiado en armar la respuesta y la corté. Probá con una consulta más corta o usá /ayuda."
    : "Tu pedido es complejo y no logré completarlo en pocos pasos. " +
      "Probá descomponerlo en consultas más cortas o usá /ayuda.";
  history = appendModelParts(history, [{ text: fallback }]);
  if (!ephemeral) {
    await persistOrAudit(
      supabase,
      telegram_user_id,
      user,
      history,
      "max-iter-path",
    );
  }
  await logEvent({
    telegram_user_id,
    perfil_id: user.perfil_id,
    rol: user.rol,
    tipo: "error",
    texto_bot: fallback,
    resultado_meta: {
      gemini: true,
      hit_max_iterations: !plazoVencido || undefined,
      plazo_vencido: plazoVencido || undefined,
      totalTokens,
      ...metaCosto(),
      toolCallsCount,
      finishReason: lastFinishReason,
    },
  }).catch(() => {});

  await cerrarCosto();
  return {
    text: fallback,
    toolCallsCount,
    iterations: plazoVencido ? vueltas : MAX_TOOL_ITERATIONS,
    finishReason: plazoVencido ? "PLAZO_VENCIDO" : lastFinishReason,
    totalTokens,
    hitMaxIterations: !plazoVencido,
    modelo,
    costoUsd: costoTotal,
    toolCalls: toolCallsRegistradas,
  };
}

/** Para tests: expone el cap. */
export const _MAX_TOOL_ITERATIONS_FOR_TESTS = MAX_TOOL_ITERATIONS;


/**
 * Nombre de la sucursal activa del bot y cuantas tiene asignadas el usuario.
 * Si algo falla se devuelve undefined: el bot tiene que seguir contestando
 * aunque no pueda rotular la sucursal.
 */
async function resolverContextoSucursal(
  supabase: SupabaseClient,
  user: BotUser,
): Promise<SucursalContext | undefined> {
  if (user.sucursal_id == null) return undefined;
  try {
    const [{ data: suc }, { count }] = await Promise.all([
      supabase.from("sucursales").select("nombre").eq("id", user.sucursal_id)
        .maybeSingle(),
      supabase.from("usuario_sucursales").select("sucursal_id", {
        count: "exact",
        head: true,
      }).eq("usuario_id", user.perfil_id),
    ]);
    const nombre = (suc as { nombre?: string } | null)?.nombre ?? null;
    if (!nombre) return undefined;
    return { nombre, asignadas: count ?? 1 };
  } catch {
    return undefined;
  }
}
