import { createContext, useContext } from "react";

/** Opt-in stacking scope for elevated modal surfaces, e.g. workout stories.
 * React context follows portals; DOM ancestry and fixed z-50 do not.
 * Outside a scope, existing app modal stacking is unchanged.
 */
export const OverlayLayerContext = createContext<number | undefined>(undefined);

export function useOverlayLayer(minimum?: number) {
  const parent = useContext(OverlayLayerContext);
  return parent === undefined ? minimum : Math.max(parent + 2, minimum ?? 0);
}
