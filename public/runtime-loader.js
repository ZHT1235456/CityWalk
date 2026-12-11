/* Versioned binary assets are fetched once, verified, and reused by the offline worker. */
importScripts('/runtime/pack.js')

async function prepareRuntimeAssets() {
  const pack = self.citywalkRuntimePack
  if (!pack) return () => {}
  const cache = await caches.open('citywalk-runtime-' + pack.version)
  const networkFetch = self.fetch.bind(self)
  const assets = new Map()
  let downloading = false
  async function valid(bytes, file) {
    if (bytes.byteLength !== file.size) return false
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return (
      Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('') ===
      file.sha256
    )
  }
  await Promise.all(
    pack.files.map(async (file) => {
      const uri = new URL('/runtime/' + file.name, self.location.href)
      const key = uri.href + '?sha256=' + file.sha256
      const cached = await cache.match(key)
      let bytes = cached && (await cached.arrayBuffer())
      if (!bytes || !(await valid(bytes, file))) {
        if (!downloading) {
          downloading = true
          self.postMessage({
            type: 'progress',
            message: '首次使用，正在下载并校验仿真组件…',
          })
        }
        bytes = null
        for (const base of pack.mirrors) {
          try {
            const response = await networkFetch(base + '/' + file.name, {
              credentials: 'omit',
              referrerPolicy: 'no-referrer',
              signal: AbortSignal.timeout(45000),
            })
            if (!response.ok) continue
            const data = await response.arrayBuffer()
            if (await valid(data, file)) {
              bytes = data
              break
            }
          } catch {
            /* The second mirror serves the same content hash. */
          }
        }
        if (!bytes)
          throw Error('首次使用需要联网下载仿真组件。请检查网络后重试。')
        await cache.put(
          key,
          new Response(bytes, { headers: { 'Content-Type': file.mime } }),
        )
      }
      assets.set(uri.href, { bytes, mime: file.mime })
    }),
  )
  self.fetch = (request, init) => {
    const url = new URL(
      typeof request === 'string' || request instanceof URL
        ? request
        : request.url,
      self.location.href,
    )
    const asset = assets.get(url.href)
    return asset
      ? Promise.resolve(
          new Response(asset.bytes, {
            headers: { 'Content-Type': asset.mime },
          }),
        )
      : networkFetch(request, init)
  }
  return () => {
    self.fetch = networkFetch
    assets.clear()
  }
}
