/**
 * Las guardas del vidrio (Liquid Glass, estética de cash-flow, dic-2026).
 *
 * Cada superficie de vidrio crea su lienzo y lee sus estilos al montarse, así que
 * el vidrio se gasta en pocos lugares:
 *  - `SinVidrio`: dentro de una tabla los botones no llevan vidrio (una fila por
 *    botón multiplica lienzos). `Table` lo prende para todo su contenido; las
 *    `<table>` armadas a mano lo prenden en su `<tbody>`.
 *  - `EnCapa`: lo que se abre encima (Dialog, BottomSheet, Popover, DropdownMenu)
 *    tampoco monta vidrio. En cash-flow, un panel abría en ~1.100 ms con vidrio y
 *    en ~700 ms sin él (CPU 4x). Los botones conservan la píldora.
 */
import { createContext, useContext } from 'react'

export const SinVidrio = createContext(false)
export const useSinVidrio = (): boolean => useContext(SinVidrio)

export const EnCapa = createContext(false)
export const useEnCapa = (): boolean => useContext(EnCapa)
