// Gesture arbitration for the mobile bottom sheet.
// At the very top of the list, a downward pull is claimed before the browser
// can start its own overscroll gesture. The sheet moves only after a deliberate
// threshold, so native scrolling and panel dragging never run together.
const TOP_EPSILON = 1;
const CAPTURE_DISTANCE = 2.5;
const DRAG_DISTANCE = 10;
const VERTICAL_DOMINANCE = 1.2;

function deltas({ startX, startY, currentX, currentY }) {
  return {
    dx: Number(currentX) - Number(startX),
    dy: Number(currentY) - Number(startY),
  };
}

function isVerticalDownward(dx, dy) {
  return dy > 0 && dy >= Math.abs(dx) * VERTICAL_DOMINANCE;
}

// Called on the first few pixels of movement. At scrollTop=0 a downward
// content scroll is impossible, so claiming it early is safe and prevents
// browser/page overscroll from competing with the sheet drag.
export function shouldCaptureDownwardSheetGesture({ startX, startY, currentX, currentY, scrollTop = 0 }) {
  const { dx, dy } = deltas({ startX, startY, currentX, currentY });
  return Number(scrollTop) <= TOP_EPSILON
    && dy >= CAPTURE_DISTANCE
    && isVerticalDownward(dx, dy);
}

// The panel itself does not move until the user makes a deliberate pull.
export function isDownwardSheetSwipe({ startX, startY, currentX, currentY, scrollTop = 0 }) {
  const { dx, dy } = deltas({ startX, startY, currentX, currentY });
  return Number(scrollTop) <= TOP_EPSILON
    && dy >= DRAG_DISTANCE
    && isVerticalDownward(dx, dy);
}
