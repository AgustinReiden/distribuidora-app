# Reglas de SQL: stock, costos, compras, regalos y combos

Se carga al trabajar con archivos de `migrations/`. Son reglas que sólo importan al escribir o
cambiar funciones SQL; el `CLAUDE.md` de la raíz deja una línea por cada una que apunta acá.
Si vas a escribir o aplicar SQL de estos temas sin abrir esta carpeta, leé este archivo antes.

- **El stock por lote lo lleva un trigger, no las RPCs.** `trg_lotes_sincronizar` (mig 223)
  consume FEFO y devuelve al lote en cada `UPDATE productos.stock`, leyendo el mismo
  `app.stock_origen` que ya usa el ledger. Un camino nuevo que **baje** stock no tiene que
  tocar `producto_lotes`: el trigger se encarga. Uno que lo **devuelva** —cancelación,
  salvedad, edición a la baja— sí tiene que etiquetarse con un origen de la lista blanca del
  trigger, o esas unidades vuelven a la bolsa "sin vencimiento" en vez de a su lote y el
  contador miente para abajo sin que falle nada. Cinco corolarios que ya mordieron (migs 229,
  234, 328, 331 y 338):
  - **La devolución que se cancela sola NO va etiquetada.** La salvedad por dañado o vencido
    devuelve las unidades y las merma en el mismo movimiento (mig 234). Si esa devolución lleva
    un origen de la lista blanca vuelve al lote por FEFO, pero la bajada de la merma sale de la
    **bolsa** primero —el camino de bajada del trigger no mira el origen—, así que el lote queda
    **+N** y la bolsa **−N** en cada rotura: el mismo contador mintiendo, para arriba. Medido
    con un lote de 100 con 50 vivas y bolsa 40, sobre una línea que salió del lote (con huella):
    con `'salvedad'` el lote termina en 53, con `'salvedad_merma'` en 50. Una línea sin huella
    vuelve a la bolsa desde #1114 con cualquiera de los dos orígenes, pero eso no hace sobrar
    `'salvedad_merma'`: la línea con huella sigue mordiendo. Las dos patas tienen que caer del
    mismo lado del mostrador. La regla de arriba rige la devolución que **queda** devuelta; ésta
    no lo está ni un renglón después. Lo que **sí** se mueve es la huella: la etiqueta no cambia
    y el contador del lote tampoco, pero el cliente ya no tiene esas unidades, así que la huella
    de la línea baja por lo mermado con la regla de la devolución (primero sus lotes, FEFO sobre
    su propia huella). Se anota en `lotes_devueltos` con `cantidad 0` y la huella real, y
    `anular_salvedad` la repone por la rama de #1085 (#1127). Rige para todo camino que devuelva
    y merme en el mismo movimiento: también la cancelación por falta de stock, que borra la
    huella del pedido.
  - `set_config` es **por transacción, no por función**. Una función que setea el origen y la
    llama otra que ya seteó el suyo le pisa la etiqueta al resto del cuerpo del caller. Si es
    un helper con varios llamadores —`revertir_bloques_auto_ajuste` es el caso— tiene que
    **guardar y restaurar** los cuatro GUCs alrededor de su `UPDATE`.
  - **Deshacer una devolución que quedó devuelta saca del lote al que volvió.** El camino de
    bajada del trigger no mira el origen tampoco al anular: un `UPDATE stock - N` pelado come la
    bolsa primero y deja el lote **+N** y la bolsa **−N** (#1050). Por eso `registrar_salvedad`
    anota en `salvedades_items.lotes_devueltos` a qué lote volvió cada unidad, y
    `anular_salvedad` resta de ahí **antes** de bajar el stock —el mismo orden que la 229 le
    dio a la compra cancelada— (migs 328 y 331). Y un ensayo de lotes con **bolsa 0 no prueba
    nada**: sin bolsa, la bajada cae en el lote por FEFO y da bien por casualidad (así se
    escondió el bug en la 316).
  - **Un lote es una identidad: se actualiza, no se borra y recrea.** Todo lo que apunta a un
    lote —la traza `pedido_item_lotes` (CASCADE), la de transferencias (SET NULL), las
    anotaciones de `lotes_devueltos`— se pierde si su fila muere. Hasta la 338
    `sincronizar_lotes_compra` borraba y recreaba los lotes en **cada** edición de la compra y
    se llevaba todo eso (#1054). Ahora actualiza el mismo lote aunque cambie la fecha, y el que
    de verdad desaparece pasa lo consumido, la traza y las anotaciones al lote que queda del
    mismo producto en la compra; si no queda ninguno y tiene traza, queda agotado (cantidad =
    lo que salió, restante 0). Un camino nuevo que "rehaga" lotes tiene que reapuntar así, no
    clonar y borrar. Corolario de la misma idea: la devolución vuelve **primero al lote de donde
    salió** la línea (su huella), y lo que excede la huella salió de la bolsa y vuelve a la
    bolsa (`_restaurar_lotes_fefo`, 338 y 342). FEFO queda sólo para la devolución que no dice
    su línea (a nivel pedido, o que no es de un pedido). Una línea de ese producto sin huella, o
    lo que excede su huella, salió de la bolsa y vuelve a la bolsa: la bajada come la bolsa
    primero, y desde la 349 toda bajada con línea deja huella (el alta desde la 256; la edición
    y el bot recién desde la 349) (#1114). Por eso `registrar_salvedad` devuelve antes de
    recortar o borrar la línea, que con la línea borrada ya no hay huella que mirar.
    La nota de crédito de venta que reingresa (B22) es una devolución que queda devuelta y no toca la
    línea: sube con `'nota_credito_venta'` (en la lista blanca) y la línea en `app.stock_pedido_item_id`,
    y anota en `nota_credito_venta_items.lotes_devueltos`; la de merma va como la salvedad
    (`'nota_credito_venta_merma'` y `'merma'`, y la huella baja a mano). Anularla saca de los lotes
    anotados antes de bajar el stock, como `anular_salvedad`.
    Un envío entre sucursales también dice de dónde salió cada unidad: su registro
    (`movimiento_sucursal_item_lotes`, 286). Cancelarlo, denegarlo o achicarlo sube el stock con
    una etiqueta que **no** está en la lista blanca (`'movimiento_*_a_su_lote'`, entra a la
    bolsa) y `_mov_lotes_devolver` le devuelve a cada lote lo que el registro dice que le sacó
    (mig 483, STK-1). `'movimiento_cancelado'`, `'movimiento_denegado'` y `'movimiento_editado'`
    siguen en la lista blanca sin que la subida de nadie las use.
    El fardo del contenedor de una promo es lo mismo (#1558, STK-19): el bloque que lo baja anota
    en `promo_ajustes.lotes_pendientes` cuánto salió de cada lote y de la bolsa (la foto de
    `_mov_lotes_foto`), y deshacerlo sube con `'auto_ajuste_promo_a_su_lote'` (a la bolsa) y le
    devuelve a cada lote lo suyo, del último bloque al primero. El bloque que cierra un cambio de
    factor (`renormalizar_bloques_por_cambio_factor`) anota igual (#1592, PRM-3). Con `'auto_ajuste_promo'`, que
    sigue en la lista blanca para la bajada, cada edición del pedido pasaba un fardo de la bolsa
    al lote. Y una subida que se compensa con una bajada **del mismo producto en el mismo
    movimiento** no va a ningún lado: el canje del mismo producto mueve sólo la diferencia, y el
    devuelto que no reingresa entra con `'cambio_producto_merma'` y se merma con `'merma'` de su fila
    de `mermas_stock`, como toda merma (#1558, STK-20 y 21; #1594). Lo que reingresa por un canje
    no va a un lote vencido: a uno vigente con hueco y, si no hay, a la bolsa (#1594, STK-2,
    decisión del dueño). La devolución que vuelve a su lote por la huella no mira el vencimiento.
    Y un camino que **deshace y rehace líneas** —editar el pedido, sustituir o repartir un
    regalo— no devuelve "a su lote": esa devolución se cancela con la bajada que viene después,
    así que va **sin etiquetar** (`'pedido_editado'`, `'sustitucion_regalo_rehecha'`: a la
    bolsa), la bajada lleva **su** línea en `app.stock_pedido_item_id`, y al final
    `_rehacer_huella_lineas` (con la foto de `_foto_huella_lineas`, tomada antes de tocar nada)
    conserva la huella que la cantidad nueva sigue cubriendo y devuelve el resto a su lote
    (#1097): **primero por línea de origen** (bonif, promo, cadena) —una línea que no cambió
    conserva su huella aunque otra del mismo producto baje, aun con un solo lote— y el
    sobrante por producto. Etiquetada, lo que salió de la bolsa volvía a un lote y el lote
    quedaba +N en cada edición; a nivel pedido, le comía la huella a otra línea del mismo
    producto. El cambio de cliente es otro de esos caminos (#1594, STK-1): la cancelación devuelve
    a su lote, así que `cambiar_cliente_pedido` le saca a cada lote lo que le devolvió (con tope en
    la foto) antes del alta, y al final rehace la huella sobre el pedido nuevo. Lo mismo con el fardo
    del contenedor (M3-1, ola 2 de #1603): lo que la cancelación le devolvió a un lote del contenedor
    vuelve a la bolsa, y el bloque que cierra el alta hereda esos lotes en sus `lotes_pendientes` (la
    parte `{"lote_id": null}`); lo que no se vuelve a cerrar vuelve a su lote. La edición
    (`actualizar_pedido_items`), la sustitución (`sustituir_regalo_pedido`) y el reparto
    (`dividir_regalo_pedido`) no deshacen y rehacen la barra: pasan lo que le restan y le suman a
    cada barra por `_barra_mover_neto`, que llama al motor una vez por promo y producto con la
    diferencia (primero lo que baja) y, si un fardo se abre en una barra y se cierra en otra del
    mismo contenedor, el bloque nuevo hereda su lote (el molde M3-1). La edición que no cambia el
    regalo no toca la barra, los bloques ni el contenedor (B19, ola 2 de #1603). Si lo único que le
    falta al pre-chequeo de la edición es stock del contenedor de una barra con bloques vivos que el
    pedido tiene y que esta edición baja (la de ese sabor; H-1 de la tanda 6 bis), las bajadas de las
    líneas van después de mover la barra, cada una con su línea, y si aun así no alcanza se rechaza
    con el mismo motivo (STK-2, tanda 6 bis): A×20 + S×4 deja C en 0, y A×10 + S×2 + C×1 entra. Lo que
    pasa el pre-chequeo sigue en el orden de siempre. Y el bloque que la barra cierra en la edición
    come la bolsa primero, que es donde están las unidades que la edición devolvió: si después el
    rehacer de la huella deja la bolsa del contenedor negativa (le devolvió al lote lo que el bloque
    se comió), ese bloque hereda el lote y el lote no sube (`_bloques_heredan_lotes_devueltos`, LOTE-A
    de la tanda 6 bis): C con un lote de 5, A×10 + S×2 + C×1 editado a A×20 + S×4 deja C en 3 con el
    lote en 3, no en 4 con la bolsa en −1. Una bolsa que no queda negativa no cambia, y una que ya
    era negativa antes de la edición sólo vuelve a donde estaba, no a 0 (#1773: la foto de las bolsas
    de antes va al helper). Un camino nuevo que
    en la misma operación baje una barra y suba otra pasa por ese helper; los que sólo suben (el
    alta, el bot) o sólo bajan (la cancelación, la eliminación, la salvedad) llaman al motor directo.
  - El gate es el check **STK-F** de `auditoria_integridad()`: falla si una función de `public`
    sube `productos.stock` de forma incremental sin mencionar `app.stock_origen`. **No tiene
    excepciones** (#1594): `registrar_ingreso_sucursal` ya no existe y `registrar_compra_completa`
    declara `'compra'`, que va a la bolsa por diseño. Si agregás una función que sube stock,
    etiquetala o el gate se pone rojo.
    Pero STK-F sólo ve **subidas** y sólo mira el código. En runtime, el check **STK-D** cuenta los
    movimientos nuevos con `origen='auto'` sin referencia (mig 336), y es `high` desde la 402
    (#1256): antes era `info` y no hacía fallar nada. Cualquier camino que **suba o baje** stock sin
    etiquetar pone rojo el gate diario (`integridad.yml`) **cuando corre en prod**, no cuando se
    aplica la migración. Se arregla etiquetando el camino y subiendo, en la misma migración, el piso
    de id del check a la última fila `'auto'` que dejó. La edición de stock por REST desde la ficha no
    puede setear el GUC, así que `registrar_cambio_stock()` la asienta como `'ajuste_manual'` de
    `auth.uid()` cuando corre como `authenticated` a `pg_trigger_depth() = 1`. Corolario: una
    función que mueve stock **no puede ser `SECURITY INVOKER`**: sin etiqueta se confundiría con
    la ficha y STK-D no la vería.
    El ledger también tiene lo que el trigger de UPDATE no ve (ola 2 de #1603): el alta de un
    producto con stock deja `0 → stock` ('alta_producto', `registrar_alta_stock`), y un camino que
    pasa unidades entre un lote y la bolsa sin mover el stock (`ajustar_lote`, y `crear_lote_manual`
    al etiquetar la bolsa: 'lote_manual', tanda 6) deja su fila con anterior = nuevo y el lote de
    referencia.
  - **El orden de locks es producto antes que lote, y productos por id ascendente** (#1255): es el
    de la venta, que bloquea los productos y deja que el trigger baje después a sus lotes. Una
    función que toca un lote lee su `producto_id` sin lock, bloquea el producto `FOR UPDATE` y
    recién ahí relee el lote bloqueado (`dar_de_baja_lote`, `ajustar_lote`); una que mueve varios
    productos los bloquea todos juntos `ORDER BY id` antes del primer `UPDATE` o del primer lock de
    lotes (`aplicar_control_stock`, `sincronizar_lotes_compra`). Al revés, contra una venta con la
    bolsa en 0, es un 40P01. Un lock de varias filas va siempre con `ORDER BY`: lo vigila
    `scripts/check-locks.mjs` (#1520), con su lista `scripts/locks-permitidas.json`, que sólo se achica.
  - **El último movimiento de un producto es el de mayor `id`, no el de `created_at` más nuevo**
    (STK-A, #1256): `created_at` es la hora de inicio de la transacción, y dos cajas en el mismo
    milisegundo quedan desordenadas. La excepción es lo importado de Taco Pozo (`tp_import_id`):
    tiene la fecha del sistema viejo y los ids al revés, y siempre precede a lo vivo.
- **La plata de un conteo se congela al aplicarlo, en `control_stock_valorizacion`** (sólo de server: es costo y el
  depósito lee las sesiones). Lo que aparece de un producto que había faltado devuelve ese faltante, al mismo costo y con
  el mismo IVA, en el mes en que aparece; el resto es sobrante y no suma. Y al revés: lo que falta de lo que había
  sobrado no resta (un conteo mal cargado y corregido, o hecho antes de cargar la compra). El estado de resultados la lee por
  `_eerr_conteos`. Un camino nuevo que ajuste stock por conteo llama a `_control_stock_valorizar` con el producto
  tomado `FOR UPDATE`; una merma, una compra o una edición a mano no pasan por ahí.
- **El conteo de stock se mide contra lo que TIENE QUE HABER, no contra el stock** (decisión del
  dueño: «cuentan todo lo que ven»). El stock baja al cargar el pedido y los fardos salen con el
  camión: tiene que haber = stock + vendido que sigue en el depósito, y qué sigue ahí lo dice una sola
  función, `_vendido_en_deposito`: pendiente, en preparación, o en camino con la ruta para mañana o
  después. Lo de la ruta de hoy va aparte (`en_camiones_de_hoy`), porque el sistema no sabe a qué hora
  sale el camión: se pregunta al bajar la planilla, y la respuesta viaja en el Excel y llega en
  `p_camiones_salieron`. «Todavía no» vale sólo el día de la descarga: al otro día la app manda «ya
  salieron» (`camionesSalieronAl`), porque los camiones de hoy ya son otros. La planilla sale siempre de `planilla_control_stock()` (admin y encargado),
  leída en el momento, nunca de la lista de la pantalla. `aplicar_control_stock` recalcula con los
  productos ya tomados: una venta, su edición o su cancelación no cambian lo que tiene que haber; una
  compra, una rotura o el camión sí, y ese producto se rechaza con `'se_movio'` y se cuenta de nuevo
  (reemplaza la de #1254, que lo dejaba adentro de la diferencia). Un camino nuevo que cambie cuándo la
  mercadería sale del depósito, o un estado de pedido nuevo, actualiza esa función.
- **El criterio de merma y la cascada de costo viven en una función, no en cada reporte.**
  `mermas_valorizadas(desde, hasta, sucursales)` (mig 238) es la única implementación del
  corte por día argentino, la exclusión de `promociones`/`promociones_reversion` y la
  valuación; `reporte_gerencial` y `reporte_mermas` la **consumen**, y por eso
  `totales.costo == kpis.mermas` cierra por construcción. La cascada sola es
  `costo_valuacion(snapshot, promedio, real, sin_iva, ii)`, y **`IS NULL` sobre ella ES el
  predicado `sin_costo`** — no mires `costo_sin_iva` por tu cuenta, que fue justo el bug de
  #511. Un reporte nuevo que valorice mermas o decida "sin costo" llama a estas dos; si
  reescribís el criterio, el gate `scripts/check-integridad.mjs` se pone rojo.
  Una merma vale el costo de hoy (el que se guarda en `mermas_stock.costo_unitario` al cargarla,
  y que `mermas_valorizadas` toma primero), **salvo la de una nota de crédito de venta** (B22 v3,
  decisión del dueño del 18/11): vale el costo con que la venta contó esas unidades
  (`costo_valuacion` con la foto de la línea), porque ese mismo costo es el que la nota le resta
  al CMV del gerencial. Con el de hoy, el costo de lo vencido se contaba dos veces distinto: 10 × 100
  a costo 60, 5 vencidos y el promedio de hoy en 75 restaban 300 del CMV y sumaban 375 de merma.
  **Y no son sólo los reportes: el que ESCRIBE `pedido_items.costo_unitario_al_crear` también
  la llama** (migs 257/258, #673). Eran seis caminos con seis copias inline —y una,
  `sustituir_regalo_pedido`, con `costo_real` pelado, que es un número distinto: 80 de 295
  productos de prod tienen `costo_real <> costo_promedio`—. El gate es el check **COSTO-D** de
  `auditoria_integridad()`: cuenta funciones de `public` que escriben esa columna sin mencionar
  `costo_valuacion`. Corolario del mismo issue: en `actualizar_pedido_items` el costo se
  calcula **después** del `INSERT ... RETURNING producto_id`, con el producto que quedó, porque
  `aplicar_sustituciones_regalo_pre_insert` puede haberlo reescrito al sustituto —la misma
  regla que la 252 le aplicó al stock y al contenedor—.
  Y al agregar un check a `auditoria_integridad()`, **mirá qué ids ya están tomados**: la
  salida es una lista y no un mapa, así que un id repetido no falla ni se nota. La familia
  `COSTO-*` ya iba por la `D` cuando parecía libre desde la `A`.

- **`productos.costo_promedio` no puede ser base de sí mismo.** El promedio vivo ya incluye la
  compra que estás por recalcular; la base es `compra_items.costo_promedio_anterior`, el
  snapshot que guardan `registrar_compra_completa` y `actualizar_compra_items` (mig 236). Sin
  ese snapshot —líneas anteriores a la 236— no se toca el promedio y se avisa: moverlo sin
  saber de dónde arranca lo corre hacia el costo de la última factura en **cada** edición (100
  u. a 10 más 100 u. a 20 dan 15 al registrar y 17,50 tras una edición sin cambios). Y el costo
  de **reposición** (`costo_real` / `costo_sin_iva` / `costo_con_iva`) es otra cosa: sólo lo
  pisa la compra más nueva del producto (`v_es_mas_reciente`), mientras que el stock y el
  promedio suman siempre, venga la factura con la fecha que venga.
  Desde la mig 407 (#1251/#1252) la base es la **foto del alta entera**: `stock_anterior` y
  `costo_promedio_anterior` de la primera línea del producto, no el stock de hoy, y la edición
  no la pisa. Editar o anular corrige el promedio **por diferencia**: lo que dejan las líneas
  nuevas menos lo que dejaban las viejas, desde la misma foto, arrastrado por las compras que
  entraron después (`_cpp_arrastrar`) y sumado al vivo, así una corrección a mano en la ficha
  sobrevive. La cuenta de una línea es **una** función, `_cpp_linea`, la del alta. El lugar de
  una línea en la cadena es su `created_at`: la edición y el clon de `cambiar_proveedor_compra`
  lo conservan, y un camino nuevo que rehaga líneas de compra también. **El arrastre también
  reescribe las fotos** de las líneas posteriores (`stock_anterior`, `stock_nuevo`,
  `costo_promedio_anterior`) con la historia corregida (#1294): si no, la segunda corrección
  sobre la misma cadena arrastra desde la historia de antes de la primera. Por eso todo camino
  que escriba o clone líneas de compra de un producto lo bloquea primero. Desde la 483 (STK-5)
  la cadena son también los **envíos aceptados** en el producto, por `resuelto_at`: aceptar
  mezcla el promedio con la misma cuenta que `_cpp_linea` con costo fijo (`stock_destino_anterior`
  y `origen_costo_promedio`), y el arrastre les reescribe la foto del stock igual que a las
  compras. Un ingreso sin costo (anterior a la 286) no movió el promedio y no entra. Y la **NC
  de devolución** corrige el promedio como una anulación parcial de la compra
  (`_cpp_devolucion_compra`, decisión del dueño del 10/11): lo devuelto sale de cada renglón en
  proporción, desde la foto del alta y con este arrastre. Desde ahí esa compra pesa lo que le
  queda: el arrastre la recorre con `cantidad × (total − devuelto) / total` (#1542), no con la
  cantidad de la factura. Un camino nuevo que recorra la cadena de un producto hace lo mismo.
  Dentro de una compra, sólo la foto del **primer** renglón de cada producto es base: el arrastre
  deriva los siguientes de la cadena (entre dos renglones de una factura no hay ventas) y sus fotos
  quedan informativas (CMP-1, tanda 6 de #1603: la que se escribía con una NC vigente sobrevivía a
  la anulación de la NC y corría el promedio). Un camino nuevo que lea fotos de renglones lee la
  del primero, como `_cpp_foto_compra`.
  Un producto **con stock y sin promedio** no tiene de dónde partir: `_cpp_linea` le da a todo su
  stock el costo del primer renglón pagado, y el regalo de la misma factura entra después y diluye
  (#1603, B2): 10 u. en stock sin promedio, 10 de regalo y 10 a 100 dan 66,67, no 100 ni 50.
  El IVA de compra que resta el estado de resultados sigue la misma cadena, en `_eerr_iva_unitario`:
  un camino nuevo que mueva `costo_promedio` se suma también ahí. Lo vigila el oráculo N1 de
  `scripts/test-estado-resultados-iva-y-consumo.sql` (todo comprado con A al 21 %, el IVA por unidad es
  el 21 % del promedio). Y uno que escriba `pedido_items.costo_unitario_al_crear` (editar, cambiar o
  repartir un regalo, cambiar el cliente) se suma en `momentos` de `_eerr_iva_compras`: la línea lleva
  el IVA de cuando tomó su costo, no el del alta del pedido.
  "Más nueva" para la reposición es
  por `(fecha_compra, created_at, id)` y sin regalos, en los dos lugares que la eligen
  (`_ninguna_compra_mas_nueva` y `_reposicion_desde_ultima_compra`): el clon tiene un id nuevo
  pero la hora del alta original (#1294). Y una B o C deja `ultimo_tipo_compra = 'FC B'` /
  `'FC C'`, que la ficha costea como lo pagado. Tampoco cuenta una compra que sus notas vigentes
  devuelven entera para ese producto (`_compra_producto_devuelto`, #1557 D10, también en el alta):
  la nota que la deja así, o su anulación, recalcula la reposición (`_reposicion_tras_nota`). Y lo
  que la recalcula desde una compra le aplica encima el mayor de los envíos aceptados después
  (`_reposicion_aplicar_envios`, D12), como hizo aceptarlos; un envío sin `origen_costo_real`
  (anterior a esa migración) no aplica nada, para no dejar la terna mezclada.
- **El costo con IVA es el neto más el IVA de cada componente** (1593-b1 de #1593; decisión del dueño
  del 19/11: «el costo neto sería: neto producto + imp internos + cargos netos + flete neto. El costo
  con IVA sería la suma del neto más el IVA de los componentes (incluido el costo del flete y cargos,
  e inclusive sus respectivos IVAs si llevan)»). El neto es `costo_real` (el del motor, con el II
  declarado y los cargos que prorratean al costo); `costo_con_iva` le suma el IVA del producto a su
  alícuota y el de cada cargo: uno gravado en factura, a la alícuota del renglón donde cae (como la
  base de IVA del motor: el sistema no tiene alícuota por cargo, y un flete al 21 % sobre un producto
  al 10,5 % queda con el 10,5 %; H8 de la revisión, queda así); uno de un tercero, su `iva_monto`; uno
  no gravado, exento o sin IVA cargado, nada. Sin crédito fiscal (ZZ, FC B o C) es lo pagado
  (`costo_real`) más el IVA de un cargo de un tercero, que lo pagado no trae. La cuenta es una,
  `_costo_con_iva_unitario` con `_compra_iva_cargos` (o `_compra_iva_cargos_de_linea` desde las filas):
  el alta, la edición y `_reposicion_desde_ultima_compra`. La ficha lo muestra tal cual y, si se
  corrige el neto, conserva lo que la compra sumó (`adicionalConIvaDeCompra`); el server hace lo mismo
  con lo que guarde cualquier ficha (`trg_productos_costo_con_iva`), mande lo que mande; los dos lo
  conservan sólo si el producto tuvo una compra (`ultimo_tipo_compra`) o su costo real tiene cargos por
  encima de neto + II, y costean un exento o no gravado al 0 % aunque no tenga alícuota cargada
  (`alicuotaIvaVenta`; en el trigger, en línea). Los productos que ya existían se
  recalcularon desde su última compra (`_recalcular_costo_con_iva`); a los que no cerraban con ella (un
  envío, una corrección a mano, otra época) se les sumó lo que la compra sumó al costo real, para que
  la ficha no cambie (rastro en `costo_con_iva_recalculos`). Ese recálculo corre una sola vez sobre todo:
  sobre productos que ya recibieron compras con la regla nueva contaría dos veces los cargos. No es base de ningún
  precio, margen del server ni CMV: lo leen los envíos (su valor y la reposición del destino), la
  ficha y la exportación.
- **Dentro de una compra los renglones que fijan costo van antes que los regalos** (#1593 CMP-A):
  el alta y la edición los recorren e insertan así, y la cadena va por id. Un regalo primero sobre
  un producto agotado no diluía nada y el pagado de después se promediaba con esas unidades al
  promedio viejo (90 o 100 en vez de 50). Un camino nuevo que inserte líneas de compra respeta ese
  orden.
- **El regalo de una compra es uno, y un cargo se reparte entre los renglones pagados** (#1593).
  Regalo es lo que no fija costo según `_cpp_fija_costo` sobre el neto a 4 decimales; el alta y la
  edición deciden con ella, y los rangos rechazan una bonificación menor al 100 % que deja el neto
  en 0. Un flete o un descuento prorrateado que pesa sobre algún renglón pagado no le da nada a los
  regalos (`_pesos_entre_pagados`, en el motor y en los pesos que se guardan; espejo
  `pesosEntrePagados`): si no, esa parte se perdía del costo.
- **El alta de una compra es un envoltorio: la lógica vive en `_registrar_compra_completa`** (07-4),
  como `guardar_gasto` y `_guardar_gasto`. `registrar_compra_completa` sólo mira la clave del
  formulario (`p_clave`, `altas_por_clave`): la misma clave con lo mismo devuelve la compra ya
  guardada (`replay`), y si esa compra se anuló, no la carga de nuevo (decisión del dueño). Un
  parámetro nuevo del alta va en las dos y en el contenido de la clave. El front guarda la clave en
  el borrador antes de mandar (`src/utils/claveCompra.ts`), por contenido. Un paso nuevo que corra
  después del alta se repite en el reintento: tiene que dar lo mismo la segunda vez, y no pisar lo que
  se corrigió en el medio (por eso el reintento devuelve `con_lotes`, y con lotes la app no manda los
  vencimientos). Si a la compra le cambiaron el proveedor, el rechazo dice cuál la reemplazó: sale de
  las notas que escribe `cambiar_proveedor_compra`, así que ese texto no se cambia suelto.
  Un rechazo de una compra que sí entró lleva `ya_entro: true`: sin eso la app la da por no cargada y
  apaga el aviso. Mientras un intento está en duda, nada cambia solo lo cargado (`enEspera` en
  `ModalCompraCarga`: la ficha de medidas, los cargos del proveedor y la bonificación esperan):
  sería otro contenido, con otra clave, y la compra entraría dos veces.
- **Cancelar una compra le borra los lotes** (`borrar_lotes_compra_cancelada`, mig 224). Todo
  camino que cancele una compra decide **antes** qué hace con ellos: `anular_compra_atomica`
  cancela primero, para que la bajada de stock no consuma FEFO de lotes ajenos y encima borre
  los propios (229); `cambiar_proveedor_compra` los reapunta al clon antes de cancelar (236,
  #566). Reapuntar y no clonar-y-borrar: `producto_lotes.compra_id` apunta a la compra, no a la
  línea, y así se conserva `cantidad_restante` sin duplicar la suma ni por un instante.
  La huella de lo que ya se vendió de esos lotes no se pierde con ellos (STK-1, tanda 6 de #1603):
  la bajada de la anulación le carga esas unidades a otros lotes por FEFO, y `anular_compra_atomica`
  les pasa esa huella (`pedido_item_lotes`) en el orden en que los consumió y hasta lo que sacó de
  cada uno; lo que salió de la bolsa no lleva huella. Si no, cancelar la venta devolvía a la bolsa lo
  que era del lote. Un camino nuevo que cancele una compra con ventas de sus lotes hace lo mismo.
  Y **corregir una compra a la baja le achica los lotes antes de bajar el stock** (482, STK-2):
  `sincronizar_lotes_compra` conserva lo consumido de cada lote (cantidad − restante), así que
  lo que la bajada del trigger consumiera FEFO lo contaría como vendido (100 corregida a 80
  quedaba 60/80 y bolsa 20) y le comería a lotes de otras compras. Lo que la bolsa no cubre
  sale de los lotes de esa compra, en cantidad y restante a la vez; `cantidad > 0`
  (CHECK) obliga a dejar 1 en cada lote intacto en una primera pasada, y el que la segunda saca
  entero se borra si nada lo referencia (STK-12: en 1/0 era una unidad «vendida» que no salió). Un camino nuevo que baje
  las unidades de una compra con vencimientos hace lo mismo. La edición recibe la foto de los vencimientos
  (`p_lotes` de `actualizar_compra_items`) y llama a `sincronizar_lotes_compra` en su transacción, con las
  salvedades que anotaron lotes de la compra tomadas antes que los productos: o se guarda todo o nada (STK-13).
  Sin `p_lotes` (un PWA de antes) no toca los lotes y esa app los manda después por separado. La nota de crédito no: lo devuelto
  sí salió, y baja sólo el restante de los lotes de su compra (#1079).
- **La cadena de sustituciones de un regalo es de la LÍNEA, no de la promo** (#1057). Cada
  línea de regalo tiene `pedido_items.regalo_cadena_id` y cada eslabón de
  `pedido_item_sustituciones` el `cadena_id` de su línea (NOT NULL, sin default: un camino nuevo
  que inserte un eslabón sin clave falla, a propósito). Las funciones de cadena reciben la clave;
  sin clave, una línea no tiene cadena. **La clave la decide el server**: `sustituir_regalo_pedido`
  la crea, `dividir_regalo_pedido` le da una nueva a cada parte, `crear_pedido_completo` le da una a
  cada parte de un reparto del alta (varias líneas de regalo de una promo) y registra sus filas de
  reparto (#1091), y `actualizar_pedido_items` la
  hereda (`regalo_elemento_con_cadena`) — una que mande el front se descarta. Una línea conservada
  de un reparto se reinserta tal cual (`app.regalo_linea_conservada`): recorrerla de nuevo desde su
  final reconvierte la cantidad. La marca "[Sustituido por: …]" va sólo si el producto no es el
  que describe el texto (`regalo_raiz_descrita`). Las puras tienen espejo en
  `src/utils/repartoRegalo.ts` y el gate de paridad (`cadenaSustitucion.espejo.json`) las corre a
  las dos: si cambiás una, cambiá la otra y sumá el caso.
  Un reparto se conserva al editar si la suma de las **cantidades de corte** de sus líneas
  (`regalo_cantidad_base` / `cantidadBaseDeLinea`: la de la raíz de la clave de cada parte) es lo
  que da la promo, no la suma de las líneas: una parte cambiada por valor queda en la unidad del
  sustituto (#1090). Por eso `dividir_regalo_pedido` no reparte una línea convertida por valor ni
  una parte cuya cantidad ya no es su corte. Y `PROMO-B` no cuenta filas de reparto ni eslabones de
  una cadena sin línea viva.
  **La conversión es una** (#1325): `regalo_cantidad_tras_eslabon`, proporcional a su eslabón en
  cualquier categoría, con espejo en `cantidadTrasEslabon` (`conversiones` del fixture). Es la que
  invierte `regalo_usos_de_linea`. Una cuenta nueva sobre el regalo de un pedido se hace en cortes
  (el guardado, `pedido_items.regalo_corte`, y sin él `regalo_usos_de_linea`; no `SUM(cantidad)`) y
  vuelve a la unidad de la línea con `_regalo_recorte`:
  una línea cambiada por valor (A×4 → P×19) está en la unidad del sustituto.
  **El sustituto de un regalo tiene tope para quien no es admin** (#1592 PRM-1, decisión del dueño
  del 16/11): entra si es del mismo rubro que el regalo con igual o menor cantidad, o si no vale
  más a precio de lista (por unidad de la línea, para abajo). Siempre contra el regalo que daba la
  promo al armarse el pedido, con lo que valía entonces (`_regalo_de_la_promo`: desde `pedidos.created_at`, que una edición no mueve, por
  `audit_logs` clave por clave; promos-B2, decisión del dueño del 24/11: si el admin cambia el regalo de la promo de
  un caramelo de $ 5 a un perfume de $ 500, el pedido de antes sigue topeado en $ 5), con el corte
  de la línea, nunca contra la línea de hoy ni el producto con que se cargó: ni sustituir dos
  veces, ni cargar otro sabor, ni repartir suben el techo. La pantalla lee ese regalo con
  `regalo_referencia_de_linea`. La regla es una, `regalo_tope_sustituto`, con espejo en `topeSustitutoRegalo` (gate:
  `topeSustituto.espejo.json`); la pantalla sugiere con ella. El pedido que rehízo un cambio de cliente mide desde el
  alta del original (N2, tanda 6 bis: `_regalo_de_la_promo` sigue su `pedido_historial`), y la
  edición acepta volver a ese regalo (o a uno de su rubro) en una promo que el pedido ya tenía aunque
  hoy la promo dé otro (N1: un reparto que ya no cierra vuelve a él, no al de hoy). El reparto la cumple sobre la suma
  de las partes, y la edición no escala una cadena por encima (`_regalo_tope_de_cadena`): lo que
  armó un admin se conserva pero no crece, **salvo** cuando la edición baja lo que da la promo y el
  sustituto es de otro rubro: ahí no puede valer más que el regalo nuevo y se rechaza
  (`regalo_sustituto_sobre_tope`, con las promos en `promociones`). Decisión del dueño del 19/11:
  «No deja guardar así: o vuelve al regalo original (R) o el pedido queda como está. Este bloqueo
  no es silencioso sino que se avisa». Sin línea guardada de la cadena (el regalo se cayó y vuelve
  con la cadena enganchada) también cuenta como que bajó. La pantalla lo avisa antes cuando sabe el
  corte guardado (RPC `regalo_corte_de_linea`; si no, decide el server) y ofrece «Volver al regalo
  original», que viaja con `regalo_original`: la línea entra sin su cadena, y la cadena queda
  cerrada con una fila de reparto del regalo a sí mismo, así que si el regalo se cae y vuelve,
  vuelve el regalo de la promo (`regalo_elemento_con_cadena` y `cadenaDelRegalo` no enganchan una
  cadena con reparto). Y el tope de la promo se mide en el corte también cuando
  la edición recibe la línea cambiada por valor tal como está (W×1 con corte 10 cuenta 10; C2 de la
  ola 2). El admin, sin tope.
- **Un regalo se mide contra la promo con la que se armó, no contra la vigente** (mig 370,
  #1164). Todo lo que mide el regalo de un pedido que ya existe —la salvedad, su anulación y
  las dos simulaciones— lee `promos_del_pedido(pedido)`, no `promocion_reglas` ni
  `promocion_productos`: es la foto de `pedido_promo_reglas`, y sin foto cae en lo vigente. Si
  mira la promo vigente, editar la promo cambia de forma retroactiva cuántos regalos "le
  tocaban" a pedidos viejos. La foto la toma `trg_capturar_promo_del_pedido` al insertar el
  primer regalo de cada promo del pedido, y se rehace en cada edición (el modal recalcula el
  regalo con la regla vigente); no se rehace al dividir ni al sustituir. La tabla es sólo de
  server: RLS sin policies y sin grants.
  **El tipo de regalo es de la foto, y la edición no lo cambia** (#1324): decisión del dueño, se
  puede cambiar el tipo de una promo con pedidos abiertos y esos pedidos no cambian. Lo que mueve
  stock de un pedido que ya existe lee `_regalo_modo_del_pedido`, nunca
  `promociones.regalo_mueve_stock` (lo vigila **PROMO-C**, que también rige para los reportes y
  tiene su lista de excepciones en `auditoria_funciones_modo_regalo_vivo`), y
  `capturar_promo_del_pedido` no pisa ese campo: si lo pisara,
  la edición devolvería con un modo y dejaría escrito otro. La barra es de la promo viva, y una
  línea de otro modo no entró en ella: `aplicar_uso_promo_acumulador` va sólo si
  `_regalo_barra_vale`, o se deshace un bloque que no se cerró y vuelve un fardo fantasma. Y
  el factor de esa línea también es de la foto. Al pasar a fracción la barra arranca en 0
  (`trg_promo_tipo_reinicia_barra`): el `usos_pendientes` de unidad entera es un contador. Y el
  reinicio marca las fotos de fracción que ya existen (`pedido_promo_reglas.barra_anterior`, #1556):
  un pedido de un tramo anterior entró en la barra que se tiró, así que no le resta ni le suma a la
  nueva, aunque su foto vuelva a coincidir con la promo. La marca no se borra al editar, y el cambio
  de cliente se la pasa al pedido nuevo y deshace lo que el alta le sumó a la barra viva: neto 0
  (1556-c1, decisión del dueño: un fardo de más subvalúa el stock).
  A un regalo de fracción en la foto que no entra en la barra viva —foto marcada, o promo que pasó
  a unidad entera— no se le suma (LV-1 de #1565, mig 502; decisión del dueño): la edición, la
  sustitución y el reparto que le dejarían a un producto del regalo más unidades de las que tiene
  se rechazan (`regalo_de_tramo_anterior`); bajarlo o sacarlo sigue. Un camino nuevo que le sume
  regalo a un pedido que ya existe mira `NOT regalo_mueve_stock` de la foto y `_regalo_barra_vale`.
  **Cada bloque de la barra se deshace con la configuración con la que se cerró** (#1592 H6, ola 2
  de #1603): la fila de `promo_ajustes` que cierra bloques anota su barra (`barra_regalo_id`, el
  regalo de la barra), sus unidades y su stock por bloque y cuántos siguen cerrados
  (`bloques_vivos`). Bajar la barra por debajo de 0 los abre del último al primero, el fardo vuelve
  al contenedor del que salió y lo que queda se vuelve a cerrar con la configuración de hoy (en el
  mismo contenedor se mueve sólo la diferencia). Una baja de la barra (salvedad, cancelación,
  edición a la baja) nunca falla por falta de stock: ese recierre se limita a lo que tiene el
  contenedor de hoy y el resto queda en la barra, aunque pase de N, hasta la próxima venta. Un camino nuevo que cierre bloques los anota igual;
  abrirlos es sólo de `aplicar_uso_promo_acumulador`, y `_contenedores_de_promos` toma también los
  contenedores de los bloques vivos. Un bloque sin anotar usa la cuenta de hoy, con el tope de lo
  que la promo le sacó a ese contenedor (PROMO-A). Aparte, el factor, el stock por bloque, el
  contenedor y el ajuste automático de una promo de fracción no cambian mientras haya pedidos sin
  entregar ni cancelar que entraron en ella (`trg_promo_config_barra_con_pedidos`, #1592 PRM-2;
  decisión del dueño, como el bulto de un producto). El tipo sí, y el regalo con su contenedor cuando
  el contenedor era el mismo regalo (la rotación muda la barra); pero pasarla de fracción a unidad
  entera se rechaza mientras su barra tenga bloques vivos y haya pedidos abiertos en ella
  (`trg_promo_tipo_con_bloques_vivos`, PRM-1 de la tanda 6 de #1603, decisión del dueño del 24/11:
  con la promo en unidad entera esos pedidos ya no abren el bloque y el contenedor queda un fardo
  abajo). Un sustituto o un sabor de reparto cuya barra no es la del contenedor de la promo cuenta
  con su propio bulto (`unidades_por_bulto` del contenedor), también del mismo rubro: sin el dato
  se rechaza (promos-B1; antes heredaba el N de la promo, que es el empaque del regalo). Lo mismo
  otro sabor cargado como regalo en el alta o la edición, también por el admin (es un dato, no un
  permiso): la regla es `_regalo_sin_bulto` (con el contenedor de la barra de cada sabor, como
  `contenedor_de_barra`), que llaman `regalo_fuera_de_promo` y la rama del admin
  de `crear_pedido_completo` y `actualizar_pedido_items`; no la pide un producto que el pedido (o
  el original de un cambio de cliente) ya tenía como regalo de esa promo. Y sólo una promo de fracción con
  ajuste automático tiene barra: en la que mueve stock o no tiene ajuste, `usos_pendientes` es un
  contador en la unidad de la línea, que `aplicar_uso_promo_acumulador` no convierte en bloques ni
  la renormalización tampoco (1592-b2), y la sustitución le pasa la diferencia (1592-b3).
- **Un combo son líneas comunes, y un producto puede ir en DOS líneas de venta** (#1191). El
  combo (`combos`, `combo_componentes`) no es un producto: en el pedido son líneas de cada
  producto con `combo_id`, `precio_sin_combo_unitario` y `origen_precio = 'combo'` (lo pone el
  trigger), con el total del combo prorrateado. Lo que queda suelto del mismo producto es otra
  línea. Todo código que asuma una línea de venta por producto tiene que sumar: el pre-chequeo
  de stock de `actualizar_pedido_items` ya suma, y la clave de huella incluye `combo_id`. **El
  front arma y el server valida**: `armarCombos` (`src/utils/combos.ts`) elige los combos y
  `combo_fuera_de_regla` comprueba que sean legítimos (estructura para todo rol; vigencia, tope,
  total y reparto exactos para quien no es admin). Las tres puras que recalcula el server
  (`_combo_total`, `_combo_prorrateo`, `_combo_cantidad`) tienen espejo con gate
  (`combos.espejo.json`): si cambiás una, cambiá la otra. El reparto no deja ninguna línea en $0
  (1592-b4): si el de siempre deja una por debajo de un centavo, cada unidad toma un centavo y el
  resto se reparte igual sin bajar de 0; si ni así se puede, NULL. `precio_fuera_de_politica` valida la
  línea de combo por su precio **sin** combo, y saca del conteo de escalas las unidades de un
  combo excluyente; una línea sin precio de lista no la valida, así que en un combo acumulable no
  puede descontar por escala, por unidad, más que lo guardado en la foto
  (`pedido_combos.precios->producto->sin_escala`, que publica `combo_fuera_de_regla` en
  `app.combo_sin_escala` y guarda `_guardar_combos_pedido`; 0 sin el dato) (promos-B4). La foto del
  combo de cada pedido es `pedido_combos`: al editar, un combo que
  el pedido ya tenía se mide contra su foto, y en un cambio de cliente, contra la del pedido
  original (`app.combo_foto_pedido`), que el pedido nuevo hereda (#1301). **Un combo que cambió de precio no
  crece** (promos-B5, decisión del dueño del 25/11): a un pedido que ya tiene un combo cuyo precio
  de hoy (`_combo_definicion`) no es el de su foto, al centavo, quien no es admin no le suma más;
  el que tiene queda a la foto, conservarlo y bajarlo andan, y `combo_fuera_de_regla` rechaza
  sumar con el combo y los dos precios («los combos nuevos cargalos en otro pedido»). El admin sí
  (decide la plata, como siempre). Sin cambio de precio, sumar anda como siempre; la edición no lo
  arma y lo avisa (`combosConPrecioCambiado`). Una foto tiene un solo precio: dos precios en un
  renglón por producto no siempre se reparten al centavo. Un lugar del combo puede
  ser una **categoría viva**
  (`combo_componentes.categoria_id`, mig 386): lo que vende lo resuelve `_combo_definicion`, así
  que nada lee `combo_componentes.producto_id` directo; en el front, `resolverLugares`. La
  prioridad es un orden: `guardar_combo` la reescribe con `orden` (`src/utils/comboOrden.ts`).
  La capa de combos va **encima** de
  `orquestarPrecios` (`src/utils/combosPedido.ts`) porque la orquestación es la del bot, que no
  arma combos.
  **La salvedad decide por el motivo** (#1192): con `cliente_rechaza` el combo se rompe
  y lo que se queda vuelve a su precio sin combo **de la foto** (`pedido_combos.precios`); con
  cualquier otro motivo mantiene el precio combo. Si romperlo sube el total, **sube sin tope**:
  es la única excepción a "rechazar sólo baja lo que se paga" (165-168), y por eso el total se
  escribe **una vez** al final (rechazo + recargo), o una boleta cobrada vería la baja y la suba
  por separado. Las unidades de un producto en un combo son un **pozo** de hasta dos líneas: la
  del combo y la que salió de él (`combo_roto_id`). `_combo_rehacer` es función del **estado**
  (armados, rechazos del cliente vivos, lo que hay), no de la historia: todo camino que cambie
  líneas de combo después del alta —salvedad, anulación— lo llama, y por eso anular en
  cualquier orden deja el pedido como si la salvedad no hubiera existido, **salvo el tope**:
  rearmar más combos de los que el pedido tenía no puede pasarlo (#1556). `_combo_rehacer` los cuenta
  como el alta, con el combo bloqueado `NOWAIT` (la anulación ya tiene los productos, y el alta toma el
  combo antes que ellos), y si el lugar ya lo tomó otro pedido rechaza con su motivo. El recargo va aparte
  de `monto_afectado` (`salvedades_items.recargo_combo`); el gate es **COMBO-B**.
- **El límite de usos de una promo cuenta el corte y lo hace cumplir un trigger** (#1261, #1300).
  Decisión del dueño: un uso es el **corte** (`regalo_cantidad_base`), en la unidad de la promo
  (subunidades en una promo con fracción), no la cantidad de la línea. Sustituir el regalo no
  mueve el cupo, y la pantalla, el aviso del pedido y el rechazo lo dicen. Una parte de un
  reparto cuenta su parte, y la suma del pedido es el regalo entero. Hay **una** cuenta,
  `_promo_usos`: la usan `trg_limite_usos_promo`, `trg_limite_usos_no_baja` y la RPC `promos_cupo`.
  **El corte de cada línea se guarda en ella** (`pedido_items.regalo_corte`, #1556, decisión del
  dueño): deducirlo deshaciendo la cadena desde la cantidad de hoy pierde información con un cambio
  por valor que achica (R×10 → W×1: de R×5 a R×14 dan todos W×1, y W×1 se deshace siempre en 10).
  Lo sella `sellar_corte_regalo_item` (trigger `pedido_items_regalo_corte`), que en un INSERT corre
  **antes** que `trg_aplicar_sustituciones_regalo` (por el nombre) y toma la cantidad que mandó quien
  inserta, en la unidad de la promo; una línea conservada de un reparto toma el corte de su parte.
  Quien lo sabe lo escribe a mano con `app.regalo_corte_manual`: sustituir lo conserva, dividir le da
  a cada parte su cantidad y el cambio de cliente copia el de la línea de X. Sin la marca, lo escrito
  a mano se recalcula, y un UPDATE de la cantidad (la salvedad) le suma lo que cambió medido con
  `regalo_usos_de_linea`. Un camino nuevo que inserte regalos en otra unidad que la de la promo, o
  que mude líneas entre pedidos, escribe el corte con la marca. La salvedad sobre la venta y las dos
  simulaciones miden con el corte guardado (sin él, `regalo_usos_de_linea`), y el recorte escribe el
  corte nuevo con la marca aunque la cantidad de la línea no cambie (1583-a: W×1 sigue W×1 con corte
  10). Para `anular_salvedad` una baja del corte también es un recorte (1592-b5): se rechaza. `trg_limite_usos_promo`, constraint trigger diferido sobre `pedido_items`, cuenta
  al confirmar en los pedidos no cancelados, con la promo bloqueada, y rechaza si pasa
  `limite_usos`; el admin no está exento. Un camino nuevo que escriba regalos no cuenta nada: lo
  cubre el trigger. El límite no se puede bajar por debajo de lo ya regalado
  (`trg_limite_usos_no_baja`): así el conteo nunca arranca pasado y sólo se rechaza lo que suma,
  nunca una salvedad o una edición que no agrega. `anular_salvedad` no choca con el cupo: no
  repone regalos de promo (`anulacion_toca_promociones`). Un camino que empiece a reponerlos
  tiene que decidir qué pasa si el cupo ya se vendió. Y `usos_pendientes` no es ese conteo: en una
  promo con fracción es el resto de la barra.
