import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'

const version = JSON.parse(
  readFileSync('node_modules/pyodide/package.json', 'utf8'),
).version
const formats = {
  'pyodide.asm.wasm': 'application/wasm',
  'python_stdlib.zip': 'application/zip',
}
const pack = {
  version,
  mirrors: [
    'https://cdn.jsdelivr.net/pyodide/v' + version + '/full',
    'https://unpkg.com/pyodide@' + version,
  ],
  files: Object.entries(formats).map(([name, mime]) => {
    const bytes = readFileSync(resolve('dist/runtime', name))
    return {
      name,
      mime,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
  }),
}
const cache = resolve('.cache')
mkdirSync(cache, { recursive: true })
const parent = realpathSync(cache)
const out = resolve(parent, 'desktop-web')
const stage = mkdtempSync(resolve(parent, 'desktop-stage-'))
const previous = resolve(parent, basename(stage) + '-previous')

// Only directories immediately under our own build cache can be replaced.
function checked(path) {
  const actual = realpathSync(path)
  if (
    actual !== path ||
    dirname(actual) !== parent ||
    !lstatSync(path).isDirectory()
  )
    throw Error('Unexpected staging directory ' + path)
  return actual
}

try {
  cpSync(resolve('dist'), stage, {
    recursive: true,
    filter: (p) => !Object.hasOwn(formats, basename(p)),
  })
  writeFileSync(
    resolve(stage, 'runtime/pack.js'),
    'self.citywalkRuntimePack=' + JSON.stringify(pack),
  )
  if (existsSync(out)) renameSync(checked(out), previous)
  try {
    renameSync(checked(stage), out)
  } catch (error) {
    if (existsSync(previous)) renameSync(checked(previous), out)
    throw error
  }
  if (existsSync(previous)) rmSync(checked(previous), { recursive: true })
} finally {
  if (existsSync(stage)) rmSync(checked(stage), { recursive: true })
}
