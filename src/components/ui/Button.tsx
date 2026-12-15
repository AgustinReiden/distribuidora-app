/**
 * Button — el primitivo de boton de la app.
 *
 * Decisiones que NO son cosmeticas:
 *  - NO fija `type`. Adentro de un `<form>` el navegador asume `submit`, y hay
 *    formularios de la app que dependen de eso (Enter manda). Si el consumidor
 *    pasa `type`, se propaga tal cual.
 *  - `loading` NO implica `disabled`. Pone `aria-busy` y muestra el spinner; si
 *    ademas hay que bloquear el click, el consumidor pasa `disabled`. Hay
 *    botones (cancelar, cerrar) que tienen que seguir andando mientras cargan.
 *  - El spinner es `<Loader2 className="w-4 h-4 animate-spin">`. Esa clase sobre
 *    el `<svg>` es CONTRATO: ModalEditarPedido.test.jsx la busca con
 *    `querySelector('svg.animate-spin')`.
 *
 * Las variantes viven en ./button-variants (regla de eslint
 * `react-refresh/only-export-components`).
 *
 * El vidrio (Liquid Glass, WebGL2, estética de cash-flow): los botones con cuerpo
 * (`primary`, `danger`, `secondary`, `success`, `hero`) en tamaño cómodo (`sm`,
 * `md`, `lg`, `icon`) llevan una `GlassLayer` teñida, que toma el color de fondo
 * del propio botón: la paleta no cambia. Quedan planos `ghost`, `iconSm` y
 * `touch` (las vistas del transportista, en teléfonos flojos), todo botón dentro
 * de una tabla (`SinVidrio`) o de una capa que se abre encima (`EnCapa`), y todo
 * botón en alto contraste, donde manda `high-contrast.css`. Sin WebGL2 (jsdom, un
 * navegador viejo) la capa no dibuja y el botón se ve con su CSS. La capa va
 * PRIMERO, antes del spinner. Los `<a>` que sólo toman `buttonClasses()` quedan
 * sin vidrio. El vidrio se carga aparte (`vidrio-diferido.ts`) y se monta tarde
 * (`useVidrioMontable`: con el navegador libre y el botón a la vista): hasta
 * entonces el botón se ve con su CSS.
 */
import { forwardRef, Suspense, useCallback, type ButtonHTMLAttributes, type ReactElement } from 'react'
import { Loader2 } from 'lucide-react'
import { useAltoContraste } from './useAltoContraste'
import { buttonClasses, type ButtonSize, type ButtonVariant } from './button-variants'
import { useEnCapa, useSinVidrio } from './vidrio'
import { CapaDeVidrio } from './vidrio-diferido'
import { useVidrioMontable } from './useVidrioMontable'

const VARIANTES_DE_VIDRIO: ReadonlySet<ButtonVariant> = new Set(['primary', 'danger', 'secondary', 'success', 'hero'])
const TAMANOS_DE_VIDRIO: ReadonlySet<ButtonSize> = new Set(['sm', 'md', 'lg', 'icon'])

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Muestra el spinner y marca `aria-busy`. No deshabilita el boton. */
  loading?: boolean
  /** Forzar (o apagar) el vidrio; por defecto lo deciden la variante, el tamaño y dónde está. */
  vidrio?: boolean
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, loading = false, vidrio, className, children, ...props },
  ref
): ReactElement {
  const enTabla = useSinVidrio()
  const enCapa = useEnCapa()
  const altoContraste = useAltoContraste()
  const porDefecto =
    !enTabla && !enCapa && VARIANTES_DE_VIDRIO.has(variant ?? 'primary') && TAMANOS_DE_VIDRIO.has(size ?? 'md')
  const conVidrio = !altoContraste && (vidrio ?? porDefecto)
  const [refVidrio, montarVidrio] = useVidrioMontable(conVidrio)
  const refs = useCallback(
    (el: HTMLButtonElement | null) => {
      refVidrio(el)
      if (typeof ref === 'function') ref(el)
      else if (ref) ref.current = el
    },
    [ref, refVidrio]
  )
  return (
    <button
      // `aria-busy` va ANTES del spread para que un consumidor que lo maneje a
      // mano pueda pisarlo; `className` y `ref` van despues para que las clases
      // calculadas (con el merge ya resuelto) sean las que quedan.
      aria-busy={loading ? true : undefined}
      {...props}
      {...(montarVidrio ? { 'data-glass-host': '' } : {})}
      ref={refs}
      className={buttonClasses({ variant, size, className })}
    >
      {montarVidrio && (
        <Suspense fallback={null}>
          <CapaDeVidrio material="tinted" />
        </Suspense>
      )}
      {loading && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  )
})
