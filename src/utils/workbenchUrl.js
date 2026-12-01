// Vite's mount path also scopes the same-origin workbench services.
export function workbenchUrl(path) {
  if (!path.startsWith('/') || path.startsWith('//')) return path
  return (import.meta.env?.BASE_URL || '/') + path.slice(1)
}
