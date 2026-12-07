// Keep the scroll viewport the same height as the visible part of the sheet.
// The sheet itself is translated, so without this adjustment its lower scroll
// viewport sits below the screen and the last items cannot be reached.
export function getSheetScrollHeight(visibleHeight, gripHeight, verticalBorders = 0) {
  const visible = Number(visibleHeight);
  const grip = Number(gripHeight);
  const borders = Number(verticalBorders) || 0;
  if (!Number.isFinite(visible) || !Number.isFinite(grip)) return 0;
  return Math.max(0, Math.floor(visible - grip - borders));
}
