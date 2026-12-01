export async function loadWorkbenchReferences(boardId, signal) {
  const path = 'workbench/references/' + encodeURIComponent(boardId) + '.json'
  const response = await fetch(import.meta.env.BASE_URL + path, { signal, headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error('读取板级参考资料失败')
  const files = await response.json()
  if (!files || typeof files !== 'object' || Array.isArray(files) || !Object.values(files).every(file => typeof file === 'string')) {
    throw new Error('板级参考资料格式异常')
  }
  return files
}
