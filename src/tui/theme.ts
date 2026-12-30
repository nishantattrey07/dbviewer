/** Semantic colors from the user-approved HTML reference. */
export const theme = {
  background: "#080a09",
  panel: "#0b0e0c",
  border: "#313831",
  text: "#d6ded5",
  muted: "#939e93",
  accent: "#dabb83",
  identity: "#a8c3a5",
  reference: "#9dbdc3",
  selected: "#20291f",
  error: "#df9b92",
} as const;

export const scrollbar = {
  showArrows: false,
  trackOptions: { backgroundColor: theme.panel, foregroundColor: "#718671" },
};
