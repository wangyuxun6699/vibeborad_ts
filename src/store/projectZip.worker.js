import { buildProjectZip, previewProjectZip } from './projectZip.js'

self.onmessage = async ({ data }) => {
  try {
    const result = data.blob ? await previewProjectZip(data.blob)
      : await buildProjectZip(data.files, data.metadata, data.image, (done, total) => self.postMessage({ done, total }))
    self.postMessage({ result })
  } catch (error) {
    self.postMessage({ error: error.message })
  }
}
