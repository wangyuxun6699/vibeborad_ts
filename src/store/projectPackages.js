import { workbenchUrl } from '../utils/workbenchUrl.js'

const api = workbenchUrl('/api/v1/project-packages')
export const packageUrl = id => api + '/' + encodeURIComponent(id) + '.zip'

async function request(options) {
  const response = await fetch(api, { cache: 'no-store', credentials: 'omit', redirect: 'error', ...options })
  const body = await response.json().catch(() => null)
  if (response.status === 401 || response.status === 403) throw new Error('请输入具有 publish 权限的平台账号令牌。')
  if (!response.ok || !body) throw new Error(body?.error?.message || '项目广场服务暂不可用（HTTP ' + response.status + '）。')
  return body
}

export async function listProjectPackages(signal) {
  const { projects } = await request({ signal })
  if (!Array.isArray(projects)) throw new Error('项目广场返回的目录格式无效。')
  return projects
}

export async function uploadProjectPackage(blob, token, signal) {
  return (await request({ method: 'POST', signal, body: blob,
    headers: { 'Content-Type': 'application/zip', Authorization: 'Bearer ' + token.trim() } })).project
}
