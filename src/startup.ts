export function startupStatus(text: string, failed = false) {
  const splash = document.getElementById('startup')
  if (
    !splash ||
    splash.hasAttribute('data-ready') ||
    splash.hasAttribute('data-error')
  )
    return
  document.getElementById('startup-status')!.textContent = text
  if (failed) {
    splash.dataset.error = ''
    splash.querySelector('form')!.hidden = false
    splash.querySelector('button')!.focus()
  }
}

export function revealStreet() {
  const splash = document.getElementById('startup')
  if (!splash || splash.hasAttribute('data-error')) return
  document.getElementById('root')!.inert = false
  splash.dataset.ready = ''
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) splash.remove()
  else window.setTimeout(() => splash.remove(), 220)
}
