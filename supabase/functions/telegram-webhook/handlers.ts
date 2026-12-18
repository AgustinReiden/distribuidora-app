// Handlers de comandos del bot. Phase 2 task 2.3 — command router con
// scope checks + 5 nuevos slash commands (/cliente, /producto, /saldo,
// /misclientes, /recorrido). Los comandos legacy /start, /ayuda, /vincular
// siguen handcoded acá porque tienen lógica especial (no necesitan tool
// invocation y deben funcionar incluso para usuarios no vinculados).
//
// Flujo de handleUpdate:
//   1. bootCommands() — registra tools + comandos en el primer call.
//   2. Audit del mensaje entrante (con perfil_id si está vinculado).
//   3. Si es un comando:
//      a. /start, /ayuda, /vincular → handler legacy.
//      b. Comando registrado en el router → scope check + invoke handler.
//      c. Comando desconocido → mensaje "no reconocido".
//   4. Si no es comando → placeholder hasta Phase 3 (Gemini).

import { canjearCodigo, resolveUserByTelegramId } from "../_shared/auth.ts";
import {
  consumirCupo,
  consumirCupoDesconocido,
  consumirCupoVincular,
  MENSAJE_CUPO_DESCONOCIDO,
  mensajeCupoAgotado,
} from "../_shared/cupo.ts";
import { logEvent, redactCodigo, TEXTO_LOG_MAX, textoDeDesconocido } from "../_shared/audit.ts";
import { TURNO_AGENTE_MS } from "../_shared/plazos.ts";
import { getServiceRoleClient } from "../_shared/supabase.ts";
import {
  answerCallbackQuery,
  ArchivoDemasiadoGrande,
  downloadTelegramFile,
  escapeMarkdownV2,
  getFile,
  sendChatAction,
  sendMessage,
  sendMessageMarkdownSafe,
} from "../_shared/telegram.ts";
import { getTranscriber, type Transcriber } from "../_shared/transcribe/index.ts";
import {
  decidirModelo,
  estadoPresupuesto,
  MENSAJE_AUDIO_SIN_PRESUPUESTO,
  MENSAJE_SOLO_BOTONES_CHAT,
  registrarCosto,
} from "../_shared/llm/presupuesto.ts";
import {
  AUDIO_MAX_BYTES,
  AUDIO_MAX_SEGUNDOS,
  costoEstimadoTranscripcionUsd,
  mensajeAudioPesado,
} from "../_shared/transcribe/limites.ts";
import {
  buildKeyboardForContext,
  buildMainMenuKeyboard,
  textoConfirmacionPedido,
} from "../_shared/telegram-keyboards.ts";
import { invokeTool, registerAllTools } from "../_shared/tools/index.ts";
import type { ToolContext } from "../_shared/tools/base.ts";
import { runAgent } from "../_shared/gemini/agent.ts";
import type {
  BotRol,
  BotUser,
  CanjearCodigoFail,
  TelegramCallbackQuery,
  TelegramUpdate,
  TelegramUser,
} from "../_shared/types.ts";
import { rolesDe } from "../_shared/types.ts";
import { formatFichaCliente } from "./formatters/cliente.ts";
import { formatFichaProducto } from "./formatters/ficha-producto.ts";
import { formatPedidoCreado } from "./formatters/pedido-creado.ts";
import { formatResumenVisita } from "./formatters/resumen-visita.ts";
import type { ResumenClienteVisitaResult } from "../_shared/tools/preventista/resumen_cliente_visita.ts";
import type { FichaClienteResult } from "../_shared/tools/common/ficha_cliente.ts";
import type { FichaProductoResult } from "../_shared/tools/common/ficha_producto.ts";
import { ERROR_PEDIDO_CANCELADO } from "../_shared/tools/preventista/crear_pedido.ts";

import { parseCommand } from "./commands/parser.ts";
import { getCommand, listCommands, registerCommand } from "./commands/router.ts";
import type { CommandSpec } from "./commands/types.ts";
import { clienteCommand } from "./commands/cliente.ts";
import { productoCommand } from "./commands/producto.ts";
import { saldoCommand } from "./commands/saldo.ts";
import { misClientesCommand } from "./commands/misclientes.ts";
import { recorridoCommand } from "./commands/recorrido.ts";
import { sugerenciasCommand } from "./commands/sugerencias.ts";
import { menuCommand } from "./commands/menu.ts";
import { resetCommand } from "./commands/reset.ts";
import { desvincularCommand } from "./commands/desvincular.ts";
import { handleSucursalSwitch, sucursalCommand } from "./commands/sucursal.ts";

// El generador usa un alfabeto de 32 símbolos (sin 0/O ni 1/I, mig 237); acá
// aceptamos alfanumérico completo a propósito: validar la forma es para no
// gastar un intento del lockout en algo que no puede ser un código, no para
// adivinar cuál era. Si el usuario escribe una O donde había un 0, no matchea
// ningún código y cae en "no existe", que es la verdad.
const CODIGO_REGEX = /^[A-Z0-9]{8}$/;

// ----------------------------------------------------------------------------
// Boot del registry. Idempotente — se llama al inicio de cada handleUpdate.
// El flag local evita registrar dos veces (si ya estaba booteado, los
// register* tirarían throw).
// ----------------------------------------------------------------------------

let _booted = false;

function bootCommands(): void {
  if (_booted) return;
  registerAllTools();
  registerCommand(clienteCommand);
  registerCommand(productoCommand);
  registerCommand(saldoCommand);
  registerCommand(misClientesCommand);
  registerCommand(recorridoCommand);
  registerCommand(sugerenciasCommand);
  registerCommand(menuCommand);
  registerCommand(resetCommand);
  registerCommand(desvincularCommand);
  registerCommand(sucursalCommand);
  _booted = true;
}

/** Test helper: permite a los tests resetear el flag. NO usar en producción. */
export function _resetBootForTests(): void {
  _booted = false;
}

/** SEG-06: lo que se contesta a quien no tiene ninguna sucursal activa asignada. */
export const MENSAJE_SIN_SUCURSAL =
  "No tenés ninguna sucursal activa asignada, así que por ahora no puedo " +
  "consultar nada. Pedile a un administrador que te asigne una desde la app.";

/** SEG-06: los comandos que no consultan datos y andan sin sucursal. */
export function comandoSinSucursal(text: string | undefined): boolean {
  const cmd = parseCommand(text?.trim() ?? "")?.command;
  return cmd === "/start" || cmd === "/ayuda" || cmd === "/help" || cmd === "/desvincular";
}

// ----------------------------------------------------------------------------
// handleUpdate — entry point del webhook.
// ----------------------------------------------------------------------------

/** Largo máximo del texto de un no vinculado en `bot_audit_log` (Bot-B21). */
export const TEXTO_DESCONOCIDO_MAX = TEXTO_LOG_MAX;

export interface OpcionesUpdate {
  /**
   * Bot-B13: el plazo del update, absoluto (ms de Date.now()), puesto al entrar
   * el request (request.ts). La transcripción y el agente corren dentro de él.
   * Sin él, arranca acá.
   */
  vence?: number;
}

/** ¿El mensaje es un /vincular? Pasa siempre: tiene su propio freno de intentos (Bot-B21). */
export function esVincular(text: string | undefined): boolean {
  return parseCommand(text?.trim() ?? "")?.command === "/vincular";
}

export async function handleUpdate(update: TelegramUpdate, opciones: OpcionesUpdate = {}): Promise<void> {
  bootCommands();
  const vence = opciones.vence ?? Date.now() + TURNO_AGENTE_MS;

  const msg = update.message;
  // El index.ts filtra updates sin message+from y sin contenido (text/voice/audio),
  // pero hacemos un guard defensivo para que este módulo sea testeable
  // de forma aislada.
  if (!msg || !msg.from) return;
  const hasContent = !!(msg.text || msg.voice || msg.audio);
  if (!hasContent) return;

  const chatId = msg.chat.id;
  const tgUser = msg.from;

  // Sólo chat privado (296). En un grupo, la respuesta a un usuario vinculado
  // —ventas, deudas, saldos— la leería todo el grupo. No se contesta nada:
  // un aviso en el grupo sería ruido en cada mensaje.
  if (msg.chat.type !== "private") {
    // Bot-B21: el log de un grupo también gasta el cupo de desconocidos (contador
    // aparte: a un vinculado no le toca el suyo). Pasado el tope, ni se loguea.
    if (!(await consumirCupoDesconocido(getServiceRoleClient(), tgUser.id)).ok) return;
    await logEvent({
      telegram_user_id: tgUser.id,
      tipo: "mensaje",
      resultado_meta: { blocked: "chat_no_privado", chat_type: msg.chat.type },
    }).catch(() => {});
    return;
  }

  // Resolvemos al usuario UNA SOLA VEZ por update.
  const user = await resolveUserByTelegramId(tgUser.id);

  // Un no vinculado tiene un cupo propio, antes de cualquier log o respuesta
  // (Bot-B21, #1690): sin tope, cada mensaje suyo escribía una fila en
  // `bot_audit_log` y una invocación. Pasado el tope, sin log; el primero que
  // se pasa en su ventana recibe UN aviso y después, silencio (decisión del
  // dueño, 03/12). `/vincular` pasa siempre: si no, quien se equivocó tipeando
  // quedaba mudo justo para vincularse, y el canje ya tiene su freno de
  // intentos (mig 237).
  // `/vincular` tiene su propio cupo, más holgado (revisión de #1757): sin
  // tope, cada intento escribía filas en el log.
  const vincular = esVincular(msg.text);
  if (vincular || !user) {
    const cupo = vincular
      ? await consumirCupoVincular(getServiceRoleClient(), tgUser.id)
      : await consumirCupoDesconocido(getServiceRoleClient(), tgUser.id);
    if (!cupo.ok) {
      if (cupo.avisar) await sendMessage(chatId, MENSAJE_CUPO_DESCONOCIDO).catch(() => {});
      return;
    }
  }

  // SEG-06 (ola 3): sin ninguna sucursal activa asignada no se opera, tampoco
  // el admin: las herramientas consultan con service_role, y sin sucursal no
  // había filtro y se veía toda la red. Quedan /start, /ayuda y /desvincular.
  if (user && user.sucursal_id == null && !comandoSinSucursal(msg.text)) {
    await logEvent({
      telegram_user_id: tgUser.id,
      perfil_id: user.perfil_id,
      rol: user.rol,
      tipo: "mensaje",
      resultado_meta: { blocked: "sin_sucursal_activa" },
    }).catch(() => {});
    await sendMessage(chatId, MENSAJE_SIN_SUCURSAL);
    return;
  }

  // Si llegó un voice/audio en lugar de texto, transcribimos antes de
  // procesar. La transcripción usa el provider de BOT_TRANSCRIPTION_MODEL
  // (default: gemini). El texto resultante se trata después como si fuera
  // un mensaje de texto normal — slash command, NL, etc.
  let text = msg.text?.trim() ?? "";
  let transcriptionMeta: Record<string, unknown> | undefined;
  // Un mensaje consume cupo una sola vez, aunque sea voz y después vaya al
  // agente.
  let cupoConsumido = false;

  if (!text && (msg.voice || msg.audio)) {
    // Transcribir cuesta plata: a quien no está vinculado no se le transcribe
    // nada, y al vinculado se le descuenta del cupo antes (296).
    if (!user) {
      await sendMessage(
        chatId,
        "Hola! Todavía no estás vinculado al sistema.\n\n" +
          "Pedí un código en la app web (Perfil > Vincular Telegram) y mandalo así:\n" +
          "/vincular K7QX2M9P",
      );
      return;
    }
    // El presupuesto del mes se mira ANTES de transcribir (#1311, BOT-9): con
    // el mes agotado, cada nota de voz se transcribía y se pagaba igual, y el
    // agente recién después contestaba "sin presupuesto". La política es la del
    // texto (`decidirModelo`): agotado con un modelo más barato disponible,
    // se sigue contestando —y escuchando—; sólo con "sólo botones" se corta,
    // sin consumir el cupo, porque no se hizo nada.
    // Bot-B10: también la parte de este chat.
    const decision = decidirModelo(await estadoPresupuesto(getServiceRoleClient(), tgUser.id));
    if (decision.modo === "solo_botones") {
      await sendMessage(chatId, decision.porChat ? MENSAJE_SOLO_BOTONES_CHAT : MENSAJE_AUDIO_SIN_PRESUPUESTO);
      return;
    }

    const cupo = await consumirCupo(getServiceRoleClient(), tgUser.id);
    if (!cupo.ok) {
      await sendMessage(chatId, mensajeCupoAgotado(cupo.motivo));
      return;
    }
    cupoConsumido = true;

    const audio = msg.voice ?? msg.audio!;
    // La duración la declara quien manda el audio (H4 de #1801): sirve para
    // avisar sin bajar nada, pero el tope de verdad son los bytes, abajo.
    if (audio.duration > AUDIO_MAX_SEGUNDOS) {
      await sendMessage(
        chatId,
        `🎤 El audio es muy largo (${audio.duration}s). Máximo ${AUDIO_MAX_SEGUNDOS}s ` +
          "(5 minutos). Probá de nuevo más corto.",
      );
      return;
    }

    void sendChatAction(chatId, "typing");

    let transcriber: Transcriber | undefined;
    // H4 de #1801: el costo es el que informa el proveedor o, si no informa,
    // el de los bytes que se le mandaron; nunca sólo la duración declarada. Se
    // cobra apenas se llamó al proveedor, aunque después falle.
    let bytesEnviados: number | null = null;
    let costoInformado: number | undefined;
    const cobrarAudio = () =>
      registrarCosto(
        getServiceRoleClient(),
        costoInformado ??
          costoEstimadoTranscripcionUsd(transcriber?.name ?? "", bytesEnviados ?? 0, audio.duration),
        1,
        tgUser.id,
      );
    let muyPesado = false;
    try {
      transcriber = getTranscriber();
      const file = await getFile(audio.file_id);
      // El tamaño lo cuenta Telegram (`getFile`, o el del mensaje si getFile no
      // lo trae): se rechaza antes de bajar nada.
      const tamanio = file.file_size ?? audio.file_size;
      if (tamanio !== undefined && tamanio > AUDIO_MAX_BYTES) {
        muyPesado = true;
      } else {
        // Y otra vez al bajarlo: sin tamaño de Telegram, corta apenas lo pasa.
        const audioData = await downloadTelegramFile(file.file_path, AUDIO_MAX_BYTES);
        const mime = audio.mime_type ?? "audio/ogg";
        bytesEnviados = audioData.byteLength;
        text = (await transcriber.transcribe(audioData, mime, {
          vence,
          alConocerCosto: (usd) => {
            costoInformado = usd;
          },
        })).trim();
        // El audio entra en el techo del mes (#1311, BOT-9): antes sólo sumaban
        // los turnos del modelo. Se cobra aunque la transcripción venga vacía.
        await cobrarAudio();
      }
    } catch (err) {
      if (err instanceof ArchivoDemasiadoGrande) {
        muyPesado = true;
      } else {
        console.error("[handler] transcription failed:", err);
        // Llegó al proveedor: se cobra igual (H4 de #1801).
        if (bytesEnviados !== null) await cobrarAudio();
        await logEvent({
          telegram_user_id: tgUser.id,
          perfil_id: user?.perfil_id,
          rol: user?.rol,
          tipo: "error",
          resultado_meta: {
            source: "voice",
            provider: transcriber?.name,
            error: err instanceof Error ? err.message : String(err),
          },
        }).catch(() => {});
        await sendMessage(
          chatId,
          "🎤 No pude transcribir el audio. Probá de nuevo o tipeá tu mensaje.",
        );
        return;
      }
    }
    if (muyPesado) {
      await sendMessage(chatId, mensajeAudioPesado());
      return;
    }

    if (!text) {
      await sendMessage(
        chatId,
        "🎤 No te entendí del audio (vino vacío). Probá hablar más cerca o tipear.",
      );
      return;
    }

    // Acknowledge: le mostramos al usuario qué entendió el bot antes de
    // procesarlo. Evita confusión si la transcripción salió torcida.
    await sendMessage(chatId, `🎤 Te entendí: "${text}"`);

    transcriptionMeta = {
      source: "voice",
      provider: transcriber?.name,
      duration: audio.duration,
      file_size: audio.file_size,
      bytes: bytesEnviados,
    };
  }

  // Audit del mensaje entrante (fail-closed: si esto explota, queremos saber).
  await logEvent({
    telegram_user_id: tgUser.id,
    perfil_id: user?.perfil_id,
    rol: user?.rol,
    tipo: "mensaje",
    // Un no vinculado puede mandar cualquier cosa: se guarda recortado (B21).
    texto_usuario: user ? text : textoDeDesconocido(text),
    // source voz/texto (#977): para medir cuánto se usa la voz.
    parametros: transcriptionMeta ?? { source: "texto" },
  });

  const parsed = parseCommand(text);
  if (parsed) {
    // ----- Comandos legacy (siempre hardcodeados) ---------------------------
    if (parsed.command === "/start") {
      return handleStart(chatId, tgUser, user);
    }
    if (parsed.command === "/ayuda" || parsed.command === "/help") {
      return handleAyuda(chatId, tgUser.id, user);
    }
    if (parsed.command === "/vincular") {
      return handleVincular(chatId, tgUser, parsed.rawArgs);
    }

    // ----- Comandos del router ---------------------------------------------
    const cmd = getCommand(parsed.command);
    if (cmd) {
      // Scope check.
      if (cmd.scope !== "guest" && !user) {
        await sendMessage(
          chatId,
          "Necesitás vincularte primero. Mandá /vincular CODIGO.",
        );
        await logEvent({
          telegram_user_id: tgUser.id,
          tipo: "comando",
          tool_name: parsed.command.slice(1),
          resultado_meta: { blocked: "no_vinculado" },
        });
        return;
      }
      if (
        Array.isArray(cmd.scope) &&
        (!user || !rolesDe(user).some((r) => (cmd.scope as ReadonlyArray<BotRol>).includes(r)))
      ) {
        const rolesTxt = cmd.scope.join(", ");
        await sendMessage(
          chatId,
          `Este comando es solo para: ${rolesTxt}.`,
        );
        await logEvent({
          telegram_user_id: tgUser.id,
          perfil_id: user?.perfil_id,
          rol: user?.rol,
          tipo: "comando",
          tool_name: parsed.command.slice(1),
          resultado_meta: { blocked: "rol_no_permitido", scope: cmd.scope },
        });
        return;
      }

      // Audit del comando ANTES de ejecutarlo (así si el handler explota,
      // sabemos que se intentó). El registry agregará tool_call/error
      // específicos por cada invokeTool.
      await logEvent({
        telegram_user_id: tgUser.id,
        perfil_id: user?.perfil_id,
        rol: user?.rol,
        tipo: "comando",
        tool_name: parsed.command.slice(1),
      });

      const toolCtx: ToolContext | null = user
        ? {
          perfil_id: user.perfil_id,
          rol: user.rol,
          roles: rolesDe(user),
          telegram_user_id: tgUser.id,
          sucursal_id: user.sucursal_id,
          supabase: getServiceRoleClient(),
        }
        : null;

      await cmd.handler({
        user,
        tgUser,
        chatId,
        rawArgs: parsed.rawArgs,
        toolCtx,
      });
      return;
    }

    // ----- Comando desconocido ---------------------------------------------
    await sendMessage(
      chatId,
      `Comando \`${escapeMarkdownV2(parsed.command)}\` no reconocido\\. Probá /ayuda\\.`,
      { parse_mode: "MarkdownV2" },
    );
    return;
  }

  // ----- Mensaje no-comando: invocar agente IA (Phase 3 task 3.2) -----------
  if (!user) {
    await sendMessage(
      chatId,
      "Hola! Todavía no estás vinculado al sistema.\n\n" +
        "Pedí un código en la app web (Perfil > Vincular Telegram) y mandalo así:\n" +
        "/vincular K7QX2M9P",
    );
    return;
  }

  // runAgent maneja audit + memory save por dentro. Solo entregamos el texto.
  // OJO: sendMessage SIN parse_mode — el LLM puede emitir texto que parezca
  // Markdown sin ser válido en MarkdownV2, y un parse error 400 deja al user
  // sin respuesta. Plain text es robusto. Si en el futuro queremos rich
  // formatting, hay que agregar un wrapper que sanitice MV2 (Phase 4+).
  //
  // Typing indicator antes de runAgent: Telegram muestra "typing..." ~5s y
  // se autodescarta. Si runAgent tarda más, el indicator se va — preferimos
  // eso a complejizar con un loop de re-emisión. Fire-and-forget: errores
  // de red en sendChatAction están atrapados ahí adentro y no propagan.
  if (!cupoConsumido) {
    const cupo = await consumirCupo(getServiceRoleClient(), tgUser.id);
    if (!cupo.ok) {
      await sendMessage(chatId, mensajeCupoAgotado(cupo.motivo));
      return;
    }
  }

  void sendChatAction(chatId, "typing");

  try {
    const result = await runAgent({
      supabase: getServiceRoleClient(),
      user,
      telegram_user_id: tgUser.id,
      userMessage: text,
      // Bot-B13: el mismo plazo del update, no uno nuevo después de transcribir.
      vence,
    });
    // Si la última tool call relevante devolvió una lista de clientes o
    // productos, adjuntamos un inline keyboard al mensaje de respuesta —
    // así las respuestas NL del LLM se sienten consistentes con los slash
    // commands (que ya tienen keyboards desde Fase 1).
    const reply_markup = result.interactableContext
      ? buildKeyboardForContext(result.interactableContext)
      : undefined;
    const ctxPedido = result.interactableContext?.kind === "pedido_confirmacion"
      ? result.interactableContext
      : undefined;
    if (ctxPedido && reply_markup) {
      // Bot-B16: Confirmar y Cancelar van con un renglón que escribe el server
      // (cliente y total del borrador), no debajo del texto del modelo.
      await sendMessage(chatId, result.text);
      await sendMessage(chatId, textoConfirmacionPedido(ctxPedido), { reply_markup });
    } else {
      await sendMessage(chatId, result.text, { reply_markup });
    }
  } catch (err) {
    console.error("[handler] runAgent failed:", err);
    await logEvent({
      telegram_user_id: tgUser.id,
      perfil_id: user.perfil_id,
      rol: user.rol,
      tipo: "error",
      resultado_meta: {
        gemini: true,
        crashed: true,
        error: err instanceof Error ? err.message : String(err),
      },
    }).catch(() => {});
    await sendMessage(chatId, errorMessageFor(err));
  }
}

/**
 * Discrimina el error de runAgent y devuelve un mensaje específico para el
 * usuario. Default mantiene el mensaje genérico de antes.
 *
 * - 429 / RateLimit: rate limiting de Gemini o Telegram. El usuario debería
 *   esperar antes de reintentar.
 * - 403 / API key issue: típicamente el bot está mal configurado a nivel
 *   infra (key inválida o IP bloqueada). El usuario no puede arreglarlo
 *   por sí mismo, pero le decimos algo claro.
 * - Otro: mensaje genérico.
 */
export function errorMessageFor(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b429\b|rate.?limit|too many requests/i.test(msg)) {
    return "⏳ Estoy saturado en este momento, probá de nuevo en 30 segundos.";
  }
  if (/\b403\b|forbidden|unauthorized|api.?key/i.test(msg)) {
    return "⚠️ Hay un problema de configuración del bot. Avisale al admin que revise los logs.";
  }
  return "❌ Tuve un problema procesando tu mensaje. Probá de nuevo en un momento o usá /ayuda.";
}

// ----------------------------------------------------------------------------
// /start
// ----------------------------------------------------------------------------

async function handleStart(
  chatId: number,
  tgUser: TelegramUser,
  user: BotUser | null,
): Promise<void> {
  // Disclaimer de privacidad alineado con la sección "Privacidad y retención"
  // del README (90 días en bot_audit_log). Lo mandamos en /start porque es
  // el primer punto de contacto y el bot no tiene UI para aceptar términos.
  // En MarkdownV2 todos los `.` `!` etc. requieren escape; el `_..._` lo
  // renderiza Telegram como italics. Si en el futuro este string crece,
  // moverlo a una constante exportable.
  const privacyMv2 =
    "_Tus mensajes y las respuestas del bot quedan registrados " +
    "\\(90 días\\) para auditoría y mejora del servicio\\._";

  if (user) {
    const nombre = escapeMarkdownV2(tgUser.first_name);
    const rol = escapeMarkdownV2(user.rol);
    // Mostramos el main menu como keyboard adjunto al mensaje de bienvenida
    // para que el usuario tenga acceso directo a las acciones principales
    // sin tener que recordar slash commands.
    const reply_markup = buildMainMenuKeyboard(user.rol);
    await sendMessage(
      chatId,
      `¡Hola, ${nombre}\\! Ya estás vinculado como *${rol}*\\.\n\n` +
        `Tocá una opción del menú o probá /ayuda\\.\n\n` +
        privacyMv2,
      { parse_mode: "MarkdownV2", reply_markup },
    );
  } else {
    // El bloque "no vinculado" iba en plain text — para consistencia y para
    // que el italics del disclaimer renderee, lo migramos a MarkdownV2 con
    // los escapes apropiados.
    await sendMessage(
      chatId,
      "¡Hola\\! Soy el asistente de la distribuidora\\.\n\n" +
        "Para empezar necesito vincularte a tu cuenta:\n" +
        "1\\. Entrá a la app web\n" +
        "2\\. Andá a tu perfil \\> 'Vincular Telegram'\n" +
        "3\\. Copiá el código de 8 caracteres\n" +
        "4\\. Mandame: /vincular K7QX2M9P\n\n" +
        "Comandos disponibles: /ayuda\n\n" +
        privacyMv2,
      { parse_mode: "MarkdownV2" },
    );
  }

  await logEvent({
    telegram_user_id: tgUser.id,
    perfil_id: user?.perfil_id,
    rol: user?.rol,
    tipo: "comando",
    tool_name: "start",
    resultado_meta: { vinculado: !!user },
  });
}

// ----------------------------------------------------------------------------
// /ayuda
// ----------------------------------------------------------------------------

async function handleAyuda(
  chatId: number,
  telegramUserId: number,
  user: BotUser | null,
): Promise<void> {
  let texto: string;
  if (!user) {
    texto = "Todavía no estás vinculado.\n\n" +
      "Generá un código en la app web (Perfil > Vincular Telegram) y mandalo:\n" +
      "/vincular K7QX2M9P";
  } else {
    texto = ayudaPorRol(user.rol);
  }

  await sendMessage(chatId, texto);

  await logEvent({
    telegram_user_id: telegramUserId,
    perfil_id: user?.perfil_id,
    rol: user?.rol,
    tipo: "comando",
    tool_name: "ayuda",
    resultado_meta: { vinculado: !!user },
  });
}

/**
 * Lista los comandos del router que el rol `rol` puede invocar y los
 * concatena con los comandos legacy. Usamos `listCommands()` (deduplicado por
 * aliases) y filtramos por scope: "any" pasa siempre, BotRol[] solo si el rol
 * está incluido, "guest" siempre se muestra.
 */
function comandosDisponiblesPara(rol: BotRol): CommandSpec[] {
  return listCommands().filter((c) => {
    if (c.scope === "any" || c.scope === "guest") return true;
    return c.scope.includes(rol);
  });
}

export function ayudaPorRol(rol: BotRol): string {
  const comunes = ["/start - Mensaje de bienvenida", "/ayuda - Ver esta lista"];

  // Comandos del router que el rol puede usar (formateados como
  // "<name> - <description>").
  const routerCmds = comandosDisponiblesPara(rol).map(
    (c) => `${c.name} - ${c.description}`,
  );

  // Qué se puede preguntar en lenguaje natural HOY (Bot-B20, #1690). Cada
  // ejemplo corresponde a una tool registrada que ese rol puede usar
  // (`allowedRoles`); si se agrega o se saca una tool, se revisa acá.
  let extras: string[];
  switch (rol) {
    case "admin":
      extras = [
        "",
        'También podés preguntarme en lenguaje natural, por ejemplo: "ventas de este mes", ' +
        '"ventas por preventista", "qué compramos en octubre", "qué clientes deben más", ' +
        '"productos con stock que no se venden".',
      ];
      break;
    case "preventista":
      extras = [
        "",
        'También podés preguntarme en lenguaje natural, por ejemplo: "cuánto vendí esta semana", ' +
        '"mis clientes atrasados", "qué suele llevar almacén gabriel", "cargale un pedido a ..." ' +
        'o "precio y stock de la coca".',
      ];
      break;
    case "transportista":
      extras = [
        "",
        'También podés preguntarme en lenguaje natural, por ejemplo: "mi recorrido de hoy", ' +
        '"cuántas paradas me quedan", "dónde queda el cliente ..." o "hay stock de la coca".',
      ];
      break;
    case "deposito":
      extras = [
        "",
        'También podés preguntarme en lenguaje natural, por ejemplo: "stock de la coca", ' +
        '"qué productos hay en gaseosas", "cuánto se vende por mes de ..." o "ficha del producto ...".',
      ];
      break;
    case "encargado":
      extras = [
        "",
        'También podés preguntarme en lenguaje natural, por ejemplo: "quién debe plata", ' +
        '"pagos del cliente ...", "clientes atrasados", "productos con stock que no se venden" ' +
        'o "cargale un pedido a ...".',
      ];
      break;
    default:
      // Defensivo: si perfiles.rol tuviera un valor fuera del union (por
      // ej. un rol nuevo que todavía no contemplamos acá), no queremos un
      // TypeError por hacer spread de undefined.
      // Logueamos warning y mostramos solo los comandos comunes.
      console.warn(`ayudaPorRol: rol no esperado "${rol as string}"`);
      extras = [];
      break;
  }

  return ["Comandos disponibles:", ...comunes, ...routerCmds, ...extras].join(
    "\n",
  );
}

// ----------------------------------------------------------------------------
// /vincular CODIGO
// ----------------------------------------------------------------------------

async function handleVincular(
  chatId: number,
  tgUser: TelegramUser,
  rawArgs: string,
): Promise<void> {
  // Tomamos el primer token como código — preservamos el comportamiento
  // original (`text.split(/\s+/)` / partes[1]). Si alguien manda
  // `/vincular K7QX2M9P basura` tomamos "K7QX2M9P" e ignoramos lo demás.
  const trimmed = rawArgs.trim();
  const firstToken = trimmed.length > 0 ? trimmed.split(/\s+/)[0] : "";
  const codigo = firstToken.toUpperCase();

  if (!codigo) {
    await sendMessage(
      chatId,
      "Uso: /vincular CODIGO\n\n" +
        "Generá un código en la app web (Perfil > Vincular Telegram) y mandalo así:\n" +
        "/vincular K7QX2M9P",
    );
    // No auditamos el "uso vacío" como error: es información inválida cero,
    // no hay codigo_redacted que loguear.
    return;
  }

  if (!CODIGO_REGEX.test(codigo)) {
    await sendMessage(
      chatId,
      "Código inválido. Deben ser 8 caracteres (letras mayúsculas y números).\n\n" +
        "Ejemplo: /vincular K7QX2M9P",
    );
    await logEvent({
      telegram_user_id: tgUser.id,
      tipo: "comando",
      tool_name: "vincular",
      parametros: { codigo_redacted: redactCodigo(codigo) },
      resultado_meta: { success: false, error: "formato" },
    });
    return;
  }

  const result = await canjearCodigo({
    codigo,
    telegram_user_id: tgUser.id,
    telegram_username: tgUser.username,
  });

  if (result.ok) {
    const nombreSafe = escapeMarkdownV2(result.user.nombre || tgUser.first_name);
    const rolSafe = escapeMarkdownV2(result.user.rol);
    await sendMessage(
      chatId,
      `✅ Vinculado correctamente, ${nombreSafe}\\.\n\n` +
        `Rol: *${rolSafe}*\n` +
        `Probá /ayuda para ver lo que puedo hacer\\.`,
      { parse_mode: "MarkdownV2" },
    );
    await logEvent({
      telegram_user_id: tgUser.id,
      perfil_id: result.user.perfil_id,
      rol: result.user.rol,
      tipo: "comando",
      tool_name: "vincular",
      parametros: { codigo_redacted: redactCodigo(codigo) },
      resultado_meta: { success: true },
    });
    return;
  }

  // result.ok === false → mapear error a mensaje claro.
  const mensaje = mensajeErrorVincular(result.error, result.segundos_restantes);
  await sendMessage(chatId, mensaje);
  await logEvent({
    telegram_user_id: tgUser.id,
    tipo: "comando",
    tool_name: "vincular",
    parametros: { codigo_redacted: redactCodigo(codigo) },
    resultado_meta: { success: false, error: result.error },
  });
}

function mensajeErrorVincular(
  error: CanjearCodigoFail["error"],
  segundosRestantes?: number,
): string {
  switch (error) {
    case "no_encontrado":
      return "❌ Ese código no existe.\n\n" +
        "Generá uno nuevo en la app web (Perfil > Vincular Telegram).";
    case "expirado":
      return "❌ Ese código expiró (duran 10 minutos).\n\n" +
        "Generá uno nuevo en la app web (Perfil > Vincular Telegram).";
    case "ya_usado":
      return "❌ Ese código ya fue usado.\n\n" +
        "Generá uno nuevo en la app web (Perfil > Vincular Telegram).";
    case "perfil_invalido":
      return "❌ El perfil asociado al código está desactivado. " +
        "Hablá con un administrador.";
    case "bloqueado": {
      // El lockout del canje (mig 237). Decimos cuánto falta: el que se
      // equivocó cinco veces de buena fe necesita saber cuándo reintentar, y
      // al que está probando códigos el minuto redondeado no le sirve de nada.
      const minutos = segundosRestantes != null
        ? Math.max(1, Math.ceil(segundosRestantes / 60))
        : 15;
      return "❌ Demasiados intentos fallidos.\n\n" +
        `Probá de nuevo en ${minutos} ${minutos === 1 ? "minuto" : "minutos"}.`;
    }
    case "apagado_por_admin":
      // #1311 (decisión del dueño): apagarlo desde el panel es definitivo hasta
      // que un admin lo vuelva a prender. Un código nuevo no lo saltea.
      return "❌ Un administrador te apagó el bot. Sólo un admin lo puede volver " +
        "a prender, desde el panel del bot.";
    case "rpc_error":
      return "❌ Hubo un error procesando tu código. Probá de nuevo en un momento.";
  }
}

// ----------------------------------------------------------------------------
// handleCallbackQuery — entry point cuando el usuario toca un inline keyboard.
// ----------------------------------------------------------------------------
//
// Formato esperado de callback_data: `v1:<action>:<arg1>[:<arg2>...]`
//
// Acciones soportadas en Fase 1:
//   - v1:cliente:<id>  → muestra la ficha del cliente.
//   - v1:visita:<id>   → resumen de visita: qué lleva y qué dejó de llevar
//                        (botones del resumen de la mañana, mig 311).
//
// Acciones reservadas (responden con un placeholder hasta que se implementen):
//   - v1:producto:<id> → ver detalle producto.
//   - v1:visitar:<id>  → marcar visita (write futuro).
//   - v1:menu:<key>    → main menu (Fase 3).
//
// Auditoría: cada callback genera una fila en bot_audit_log con `tipo='comando'`
// y `parametros: { source: 'callback', action, args }`. NO ampliamos el enum
// `tipo` con un valor 'callback' nuevo en este PR — eso requeriría una
// migration y no agrega valor inmediato (se puede filtrar por
// `parametros->>'source' = 'callback'`).

const CALLBACK_VERSION = "v1";

interface ParsedCallback {
  action: string;
  args: string[];
}

function parseCallbackData(raw: string | undefined): ParsedCallback | null {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw.split(":");
  if (parts.length < 2) return null;
  if (parts[0] !== CALLBACK_VERSION) return null;
  const [, action, ...args] = parts;
  if (!action) return null;
  return { action, args };
}

export async function handleCallbackQuery(cb: TelegramCallbackQuery): Promise<void> {
  bootCommands();

  const tgUser = cb.from;
  const chatId = cb.message.chat.id;

  // Sólo chat privado (296): un botón apretado en un grupo mandaría la
  // respuesta al grupo.
  if (cb.message.chat.type !== "private") {
    await answerCallbackQuery(cb.id, {
      text: "El bot sólo funciona en chat privado.",
      show_alert: true,
    });
    return;
  }

  // Defense-in-depth: el caller (index.ts) ya garantiza que cb.from existe,
  // pero parseamos los args con cuidado igual.
  const parsed = parseCallbackData(cb.data);
  if (!parsed) {
    await answerCallbackQuery(cb.id, {
      text: "Acción no reconocida.",
      show_alert: false,
    });
    // Bot-B21: un callback inventado tampoco escribe el log sin tope (contador
    // aparte del de los vinculados).
    if (!(await consumirCupoDesconocido(getServiceRoleClient(), tgUser.id)).ok) return;
    await logEvent({
      telegram_user_id: tgUser.id,
      tipo: "error",
      resultado_meta: {
        source: "callback",
        error: "callback_data_inválido",
        raw: cb.data ?? null,
      },
    }).catch(() => {});
    return;
  }

  const user = await resolveUserByTelegramId(tgUser.id);
  if (!user) {
    await answerCallbackQuery(cb.id, {
      text: "Vinculá tu cuenta primero.",
      show_alert: true,
    });
    // Mismo cupo que los mensajes de un no vinculado (Bot-B21, #1690): pasado
    // el tope, ni el aviso ni el log.
    if (!(await consumirCupoDesconocido(getServiceRoleClient(), tgUser.id)).ok) return;
    await sendMessage(
      chatId,
      "Para usar los botones necesito que estés vinculado.\n\n" +
        "Pedí un código en la app web (Perfil > Vincular Telegram) y mandalo " +
        "así: /vincular K7QX2M9P",
    );
    await logEvent({
      telegram_user_id: tgUser.id,
      tipo: "comando",
      tool_name: parsed.action,
      parametros: {
        source: "callback",
        action: parsed.action,
        args: parsed.args,
      },
      resultado_meta: { blocked: "no_vinculado" },
    }).catch(() => {});
    return;
  }

  // SEG-06 (ola 3): sin sucursal activa, ningún botón consulta (salvo Ayuda).
  if (user.sucursal_id == null && !(parsed.action === "menu" && parsed.args[0] === "ayuda")) {
    await answerCallbackQuery(cb.id, { text: MENSAJE_SIN_SUCURSAL, show_alert: true });
    return;
  }

  // Audit del callback ANTES de ejecutar (mismo patrón que comandos en el
  // router): si el handler explota, queda registro del intento.
  await logEvent({
    telegram_user_id: tgUser.id,
    perfil_id: user.perfil_id,
    rol: user.rol,
    tipo: "comando",
    tool_name: parsed.action,
    parametros: {
      source: "callback",
      action: parsed.action,
      args: parsed.args,
    },
  });

  const toolCtx: ToolContext = {
    perfil_id: user.perfil_id,
    rol: user.rol,
    roles: rolesDe(user),
    telegram_user_id: tgUser.id,
    sucursal_id: user.sucursal_id,
    supabase: getServiceRoleClient(),
  };

  switch (parsed.action) {
    case "cliente":
      return handleCallbackCliente(cb, toolCtx, parsed.args);
    case "visita":
      return handleCallbackVisita(cb, toolCtx, parsed.args);
    case "producto":
      return handleCallbackProducto(cb, toolCtx, parsed.args);
    case "menu":
      return handleCallbackMenu(cb, user, toolCtx, parsed.args);
    case "sucursal_switch":
      return handleCallbackSucursalSwitch(cb, user, parsed.args);
    case "pedido_confirmar":
      return handleCallbackPedidoConfirmar(cb, user, toolCtx, parsed.args);
    case "pedido_cancelar":
      return handleCallbackPedidoCancelar(cb, user, parsed.args);
    case "visitar":
      // Reservada: confirmamos el callback y respondemos con placeholder.
      // Acciones de write con confirmación están out of scope hasta una
      // iteración futura.
      await answerCallbackQuery(cb.id, {
        text: "Esa acción todavía no está disponible.",
      });
      return;
    default:
      await answerCallbackQuery(cb.id, {
        text: "Acción desconocida.",
      });
      return;
  }
}

async function handleCallbackSucursalSwitch(
  cb: TelegramCallbackQuery,
  user: BotUser,
  args: string[],
): Promise<void> {
  const chatId = cb.message.chat.id;
  // Defense-in-depth: el comando /sucursal hoy es solo admin, así que el
  // botón también debe ser admin-only. (Aún si un usuario se las arregla
  // para mandar el callback_data crudo, lo bloqueamos acá.)
  if (user.rol !== "admin") {
    await answerCallbackQuery(cb.id, {
      text: "Solo admins pueden cambiar la sucursal activa.",
      show_alert: true,
    });
    return;
  }
  const idStr = args[0];
  const target_id = idStr ? parseInt(idStr, 10) : NaN;
  if (!Number.isFinite(target_id) || target_id <= 0) {
    await answerCallbackQuery(cb.id, { text: "ID de sucursal inválido." });
    return;
  }

  try {
    const result = await handleSucursalSwitch({
      telegram_user_id: cb.from.id,
      perfil_id: user.perfil_id,
      current_sucursal_id: user.sucursal_id,
      target_id,
    });
    if (!result.ok) {
      await answerCallbackQuery(cb.id, {
        text: result.error,
        show_alert: true,
      });
      return;
    }
    await answerCallbackQuery(cb.id, {
      text: `✅ ${result.nombre}`,
    });
    await sendMessage(
      chatId,
      `✅ Sucursal activa: ${result.nombre}.\n\n` +
        `Las próximas consultas (ventas, deuda, etc.) van a ser de esa sucursal.`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[callback sucursal_switch] failed:", msg);
    await answerCallbackQuery(cb.id, {
      text: "No pude cambiar la sucursal. Probá de nuevo.",
      show_alert: true,
    });
  }
}

// ----------------------------------------------------------------------------
// Pedido confirmar/cancelar — write tools del bot (Phase A iter 1)
// ----------------------------------------------------------------------------
//
// El flujo:
//   1. previsualizar_pedido (read-only) deja una row en bot_pedidos_pendientes
//      con TTL 10 min y devuelve confirmacion_id (UUID).
//   2. agent.ts arma keyboard inline con [Confirmar / Cancelar] basado en el
//      InteractableContext "pedido_confirmacion".
//   3. Tap "Confirmar" → callback v1:pedido_confirmar:<UUID> → invoca tool
//      crear_pedido (que llama RPC crear_pedido_completo_bot).
//   4. Tap "Cancelar" → callback v1:pedido_cancelar:<UUID> → marca el pendiente
//      como consumido (sin crear pedido) + edita el mensaje original con
//      "❌ Cancelado".
//
// Defensa-en-profundidad: solo admin/encargado/preventista pueden invocar.
// El RPC además valida que el confirmacion_id pertenezca al perfil_id.

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handleCallbackPedidoConfirmar(
  cb: TelegramCallbackQuery,
  user: BotUser,
  toolCtx: ToolContext,
  args: string[],
): Promise<void> {
  const chatId = cb.message.chat.id;
  if (!rolesDe(user).some((r) => ["admin", "encargado", "preventista"].includes(r))) {
    await answerCallbackQuery(cb.id, {
      text: "No tenés permiso para crear pedidos.",
      show_alert: true,
    });
    return;
  }
  const confirmacionId = args[0];
  if (!confirmacionId || !UUID_REGEX.test(confirmacionId)) {
    await answerCallbackQuery(cb.id, { text: "Confirmación inválida." });
    return;
  }

  // Apagar el spinner ya — el resto puede tomar 1-2 seg.
  await answerCallbackQuery(cb.id, { text: "Creando pedido..." });

  const result = await invokeTool(
    "crear_pedido",
    { confirmacion_id: confirmacionId },
    toolCtx,
  );

  if (!result.ok) {
    const errMsg = result.error === "permiso_denegado"
      ? "No tenés permiso para crear pedidos."
      : result.error === ERROR_PEDIDO_CANCELADO
      ? "❌ Ese pedido lo cancelaste, así que no se creó. Si lo querés, mandámelo de nuevo."
      : `❌ No pude crear el pedido: ${result.error}`;
    await sendMessage(chatId, errMsg);
    return;
  }

  const data = result.data as { pedido_id: number; total: number; cargo_envio?: number; saldo_a_favor_aplicado?: number };
  await sendMessage(chatId, formatPedidoCreado(data));
}

async function handleCallbackPedidoCancelar(
  cb: TelegramCallbackQuery,
  user: BotUser,
  args: string[],
): Promise<void> {
  const chatId = cb.message.chat.id;
  const confirmacionId = args[0];
  if (!confirmacionId || !UUID_REGEX.test(confirmacionId)) {
    await answerCallbackQuery(cb.id, { text: "Confirmación inválida." });
    return;
  }
  // Marcar el pendiente como consumido (sin crear pedido). UPDATE limitado a
  // pendientes del propio user — defensa contra hijack del callback_data.
  // `cancelado_at` distingue el cancelado del creado (#1311): si después se
  // toca "Confirmar", el bot contesta que se canceló, no "pedido ya creado".
  // Sólo un borrador vivo se cancela: uno ya creado sigue creado.
  const sb = getServiceRoleClient();
  const { data, error } = await sb
    .from("bot_pedidos_pendientes")
    .update({ consumido: true, cancelado_at: new Date().toISOString() })
    .eq("id", confirmacionId)
    .eq("perfil_id", user.perfil_id)
    .eq("consumido", false)
    .select("id");
  if (error) {
    console.error("[callback pedido_cancelar]:", error.message);
    await answerCallbackQuery(cb.id, {
      text: "No pude cancelar. Igual el borrador expira en 10 min.",
      show_alert: false,
    });
    return;
  }
  // Ninguna fila: el borrador ya se había usado (el pedido existe) o no es
  // suyo. Contestar "Cancelado" le hacía creer que lo anuló.
  if (((data ?? []) as unknown[]).length === 0) {
    await answerCallbackQuery(cb.id, { text: "Ya no se puede cancelar" });
    await sendMessage(
      chatId,
      "Ese pedido ya se había creado, así que no lo cancelé. Si hay que anularlo, hacelo desde la app.",
    );
    return;
  }
  await answerCallbackQuery(cb.id, { text: "Cancelado" });
  await sendMessage(
    chatId,
    "❌ Cancelado. Si querés cargarlo de nuevo, mandame el pedido completo otra vez.",
  );
}

async function handleCallbackCliente(
  cb: TelegramCallbackQuery,
  toolCtx: ToolContext,
  args: string[],
): Promise<void> {
  // `user` no es necesario acá — su info (perfil_id, rol, sucursal_id) ya
  // viaja en `toolCtx`, y los permission gates los hace `invokeTool`
  // basándose en `toolCtx.rol`.
  const chatId = cb.message.chat.id;
  const idStr = args[0];
  const cliente_id = idStr ? parseInt(idStr, 10) : NaN;
  if (!Number.isFinite(cliente_id) || cliente_id <= 0) {
    await answerCallbackQuery(cb.id, { text: "ID de cliente inválido." });
    return;
  }

  const result = await invokeTool(
    "ficha_cliente",
    { cliente_id },
    toolCtx,
  );

  if (!result.ok) {
    // invokeTool devuelve ok:false con códigos como 'permiso_denegado',
    // 'tool_no_existe' o un error genérico desde el handler. El audit ya
    // queda registrado por invokeTool — solo respondemos al usuario.
    const errMsg = result.error === "permiso_denegado"
      ? "No tenés permiso para ver este cliente."
      : "No pude abrir la ficha del cliente.";
    await answerCallbackQuery(cb.id, { text: errMsg, show_alert: true });
    return;
  }

  const ficha = result.data as FichaClienteResult;
  const text = formatFichaCliente(ficha);
  // Mandamos el mensaje con MarkdownV2 + fallback plain (mismo patrón que
  // los slash commands de cliente).
  try {
    await sendMessageMarkdownSafe(chatId, text);
  } catch (err) {
    console.error("[callback cliente] sendMessage failed:", err);
    await answerCallbackQuery(cb.id, {
      text: "No pude enviar la ficha. Probá de nuevo.",
      show_alert: true,
    });
    return;
  }

  // OK → confirmamos el callback (apaga el spinner).
  await answerCallbackQuery(cb.id);
}

/**
 * Botón "🧾 <cliente>" del resumen de la mañana (mig 311): el resumen de visita
 * sin pasar por el modelo. El gate es el de la herramienta —`invokeTool` mira
 * el rol y la RPC la cartera—, así que un preventista que reenvía el botón de
 * otro rebota igual que si lo pidiera por chat.
 */
async function handleCallbackVisita(
  cb: TelegramCallbackQuery,
  toolCtx: ToolContext,
  args: string[],
): Promise<void> {
  const chatId = cb.message.chat.id;
  const cliente_id = args[0] ? parseInt(args[0], 10) : NaN;
  if (!Number.isFinite(cliente_id) || cliente_id <= 0) {
    await answerCallbackQuery(cb.id, { text: "ID de cliente inválido." });
    return;
  }

  const result = await invokeTool("resumen_cliente_visita", { cliente_id }, toolCtx);
  if (!result.ok) {
    const errMsg = result.error === "permiso_denegado"
      ? "No tenés permiso para ver este cliente."
      : "No pude armar el resumen del cliente.";
    await answerCallbackQuery(cb.id, { text: errMsg, show_alert: true });
    return;
  }

  try {
    await sendMessageMarkdownSafe(chatId, formatResumenVisita(result.data as ResumenClienteVisitaResult));
  } catch (err) {
    console.error("[callback visita] sendMessage failed:", err);
    await answerCallbackQuery(cb.id, {
      text: "No pude enviar el resumen. Probá de nuevo.",
      show_alert: true,
    });
    return;
  }
  await answerCallbackQuery(cb.id);
}

async function handleCallbackProducto(
  cb: TelegramCallbackQuery,
  toolCtx: ToolContext,
  args: string[],
): Promise<void> {
  // Mismo patrón que handleCallbackCliente — el rol y el scope los hace
  // invokeTool basándose en `toolCtx`.
  const chatId = cb.message.chat.id;
  const idStr = args[0];
  const producto_id = idStr ? parseInt(idStr, 10) : NaN;
  if (!Number.isFinite(producto_id) || producto_id <= 0) {
    await answerCallbackQuery(cb.id, { text: "ID de producto inválido." });
    return;
  }

  const result = await invokeTool(
    "ficha_producto",
    { producto_id },
    toolCtx,
  );

  if (!result.ok) {
    const errMsg = result.error === "permiso_denegado"
      ? "No tenés permiso para ver este producto."
      : "No pude abrir la ficha del producto.";
    await answerCallbackQuery(cb.id, { text: errMsg, show_alert: true });
    return;
  }

  const ficha = result.data as FichaProductoResult;
  const text = formatFichaProducto(ficha);
  try {
    await sendMessageMarkdownSafe(chatId, text);
  } catch (err) {
    console.error("[callback producto] sendMessage failed:", err);
    await answerCallbackQuery(cb.id, {
      text: "No pude enviar la ficha. Probá de nuevo.",
      show_alert: true,
    });
    return;
  }

  await answerCallbackQuery(cb.id);
}

/**
 * Resuelve los callbacks del main menu (`v1:menu:<key>`). Los keys que
 * mapean a un slash command sin args (ayuda, mis_clientes, sugerencias,
 * recorrido) reusan el comando registrado para no duplicar lógica.
 * Los keys que requieren input del usuario (buscar_cliente, buscar_producto)
 * mandan un prompt de NL y el LLM se encarga después.
 */
async function handleCallbackMenu(
  cb: TelegramCallbackQuery,
  user: BotUser,
  toolCtx: ToolContext,
  args: string[],
): Promise<void> {
  const chatId = cb.message.chat.id;
  const key = args[0];
  if (!key) {
    await answerCallbackQuery(cb.id, { text: "Opción inválida." });
    return;
  }

  // Apagamos el spinner del botón al toque para que la UI responda fluida —
  // el slash command que viene después puede tomar segundos.
  await answerCallbackQuery(cb.id);

  switch (key) {
    case "ayuda":
      await handleAyuda(chatId, cb.from.id, user);
      return;

    case "mis_clientes": {
      const cmd = getCommand("/misclientes");
      if (cmd) {
        await cmd.handler({
          user,
          tgUser: cb.from,
          chatId,
          rawArgs: "",
          toolCtx,
        });
      }
      return;
    }

    case "sucursal": {
      // Bot-B6 (#1690): el menú del admin ofrece este botón. Respeta el scope
      // del comando igual que el router (`handleUpdate`).
      const cmd = getCommand("/sucursal");
      if (!cmd) return;
      if (
        Array.isArray(cmd.scope) &&
        !rolesDe(user).some((r) => (cmd.scope as ReadonlyArray<BotRol>).includes(r))
      ) {
        await sendMessage(chatId, `Este comando es solo para: ${cmd.scope.join(", ")}.`);
        return;
      }
      await cmd.handler({
        user,
        tgUser: cb.from,
        chatId,
        rawArgs: "",
        toolCtx,
      });
      return;
    }

    case "sugerencias": {
      const cmd = getCommand("/sugerencias");
      if (cmd) {
        await cmd.handler({
          user,
          tgUser: cb.from,
          chatId,
          rawArgs: "",
          toolCtx,
        });
      }
      return;
    }

    case "recorrido": {
      const cmd = getCommand("/recorrido");
      if (cmd) {
        await cmd.handler({
          user,
          tgUser: cb.from,
          chatId,
          rawArgs: "",
          toolCtx,
        });
      }
      return;
    }

    case "buscar_cliente":
      await sendMessage(
        chatId,
        "👥 ¿Qué cliente buscás?\n" +
          "Mandame el nombre o código (ej: \"almacén gabriel\" o \"549\").",
      );
      return;

    case "buscar_producto":
      await sendMessage(
        chatId,
        "📦 ¿Qué producto buscás?\n" +
          "Mandame el nombre, código, o un tipo (ej: \"coca\", \"gaseosas naranja\").",
      );
      return;

    default:
      await sendMessage(chatId, "Opción del menú no reconocida.");
      return;
  }
}
