// Safari can bypass the viewport scale limits. Cancel its native zoom
// gestures without intercepting ordinary touch scrolling or taps.
export function lockPageZoom() {
  const stopGesture = event => event.preventDefault()
  // WebKitGTK/WPE ignore user-scalable/maximum-scale and CSS touch-action for
  // native pinch zoom, but honor preventDefault on multi-touch events. Only
  // multi-touch is blocked so single-finger scrolling and taps stay native.
  const stopMultiTouch = event => {
    if (event.touches && event.touches.length > 1) event.preventDefault()
  }
  const stopZoomWheel = event => {
    if (event.ctrlKey || event.metaKey) event.preventDefault()
  }
  document.addEventListener('gesturestart', stopGesture, { passive: false })
  document.addEventListener('gesturechange', stopGesture, { passive: false })
  document.addEventListener('touchstart', stopMultiTouch, { passive: false })
  document.addEventListener('touchmove', stopMultiTouch, { passive: false })
  document.addEventListener('wheel', stopZoomWheel, { passive: false })
  return () => {
    document.removeEventListener('gesturestart', stopGesture)
    document.removeEventListener('gesturechange', stopGesture)
    document.removeEventListener('touchstart', stopMultiTouch)
    document.removeEventListener('touchmove', stopMultiTouch)
    document.removeEventListener('wheel', stopZoomWheel)
  }
}
