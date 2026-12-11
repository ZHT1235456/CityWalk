import { copyFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const target = join(root, 'CityWalk.exe')
const staged = target + '.' + process.pid + '.tmp'
try {
  await copyFile(join(root, 'src-tauri/target/release/citywalk.exe'), staged)
  await rename(staged, target)
  console.log(target, (await stat(target)).size, 'bytes')
} finally {
  await rm(staged, { force: true })
}
