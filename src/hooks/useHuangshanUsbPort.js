import { useEffect, useState } from 'react'
import { isHuangshanUsbPort, requestHuangshanUsbPort } from '../utils/huangshanUsbFlash'
import { webSerialUnavailableReason } from '../utils/usbFlash'

export function useHuangshanUsbPort() {
  const [ports, setPorts] = useState([])
  const [selection, setSelection] = useState(null)
  const unavailable = webSerialUnavailableReason()

  useEffect(() => {
    if (unavailable) return
    const serial = navigator.serial
    let revision = 0
    async function refresh() {
      const ticket = ++revision
      try {
        const permitted = await serial.getPorts()
        if (ticket === revision) setPorts(permitted.filter(isHuangshanUsbPort).filter(port => port.connected !== false))
      } catch {
        if (ticket === revision) setPorts([])
      }
    }
    refresh()
    serial.addEventListener('connect', refresh)
    serial.addEventListener('disconnect', refresh)
    return () => {
      revision += 1
      serial.removeEventListener('connect', refresh)
      serial.removeEventListener('disconnect', refresh)
    }
  }, [unavailable])

  const port = ports.includes(selection) ? selection : ports.length === 1 ? ports[0] : null

  async function selectPort() {
    const chosen = await requestHuangshanUsbPort()
    setPorts(current => current.includes(chosen) ? current : [...current, chosen])
    setSelection(chosen)
    return chosen
  }

  return { port, portCount: ports.length, unavailable, selectPort }
}
