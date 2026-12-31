/** Cómo se ve un botón del chofer, sea un botón o un enlace («Cómo llego», «Llamar»). */
const TIPOS = {
  comun: 'min-h-[52px] border border-stone-300 bg-white text-stone-900 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-100',
  principal: 'min-h-[52px] border border-brand-600 bg-brand-600 text-white',
  entrega: 'min-h-[68px] border border-green-700 bg-green-700 text-lg text-white',
  transfirio: 'min-h-[52px] border border-sky-300 bg-sky-100 text-sky-800 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-200',
  problema: 'min-h-[52px] border border-red-300 bg-white text-red-700 dark:border-red-800 dark:bg-stone-800 dark:text-red-300',
  link: 'min-h-[44px] text-brand-700 underline underline-offset-4 dark:text-brand-300',
} as const
const FORMA = 'w-full rounded-[14px] px-3 py-2 font-semibold leading-tight transition active:scale-[.99] disabled:cursor-default disabled:opacity-45'
export type TipoDeBoton = keyof typeof TIPOS
export const claseBoton = (tipo: TipoDeBoton = 'comun', mas = ''): string => `${FORMA} ${TIPOS[tipo]} ${mas}`
