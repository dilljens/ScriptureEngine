// Safari can bypass the viewport scale limits. Cancel its native zoom
// gestures without intercepting ordinary touch scrolling or taps.
export function lockPageZoom() {
  const stopGesture = event => event.preventDefault()
  const stopZoomWheel = event => {
    if (event.ctrlKey || event.metaKey) event.preventDefault()
  }
  document.addEventListener('gesturestart', stopGesture, { passive: false })
  document.addEventListener('gesturechange', stopGesture, { passive: false })
  document.addEventListener('wheel', stopZoomWheel, { passive: false })
  return () => {
    document.removeEventListener('gesturestart', stopGesture)
    document.removeEventListener('gesturechange', stopGesture)
    document.removeEventListener('wheel', stopZoomWheel)
  }
}
