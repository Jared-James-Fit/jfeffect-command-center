/** Shared heatmap colours: the rendering and legend always read the same values. */
export const RECOVERY_COLORS = {
  light: { recovered:"#edc4be", moderate:"#c76d62", elevated:"#a32332", none:"#c4c8cf", pain:"#00758a" },
  dark: { recovered:"#765055", moderate:"#ba6261", elevated:"#f04b4b", none:"#535761", pain:"#a5e8f4" },
} as const;
export const WORKLOAD_LEVELS = {
  light:["#f0c9c5","#dc928b","#c34f50","#a32332"],
  dark:["#66363d","#963b43","#ca4149","#f04b4b"],
} as const;
export const RECOVERY_STATES = ["recovered","moderate","elevated","none"] as const;
export const RECOVERY_WORDS = ["Lower fatigue","Moderate","Elevated","No data"] as const;
