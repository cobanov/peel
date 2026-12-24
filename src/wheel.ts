type Turn = Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY" | "timeStamp">;

/** Events closer together than this belong to one movement. */
const PAUSE_MS = 200;

/** Whether a movement that starts like this comes from a mouse wheel. */
function startsLikeAWheel({ deltaMode, deltaX, deltaY }: Turn): boolean {
  if (deltaMode === 1) return true;
  if (deltaX !== 0 || deltaY === 0) return false;
  // Most systems send steps of 100 pixels or more. macOS counts in 65536ths of a 40 pixel line and
  // starts at about 4 pixels. A trackpad sends whole pixels and starts with a few.
  if (Math.abs(deltaY) >= 100 || deltaY % 40 === 0) return true;
  return !Number.isInteger(deltaY) && Number.isInteger((deltaY / 40) * 65536);
}

/**
 * Tells a mouse wheel, which zooms, from a trackpad, which pans. The start of a movement decides, so a
 * fast swipe does not turn into a zoom halfway.
 */
export function createWheelSense(): (e: Turn) => boolean {
  let last = -Infinity;
  let wheel = false;
  return (e) => {
    if (e.timeStamp - last > PAUSE_MS) wheel = startsLikeAWheel(e);
    last = e.timeStamp;
    return wheel;
  };
}
