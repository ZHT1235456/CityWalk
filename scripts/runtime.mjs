import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'

export function prepareRuntime() {
  const out = 'public/runtime'
  mkdirSync(out, { recursive: true })
  for (const name of [
    'pyodide.js',
    'pyodide.asm.js',
    'pyodide.asm.wasm',
    'python_stdlib.zip',
    'pyodide-lock.json',
  ]) {
    const target = join(out, name)
    const source = join('node_modules/pyodide', name)
    if (!existsSync(target) || statSync(target).size !== statSync(source).size)
      copyFileSync(source, target)
  }
  writeFileSync(join(out, 'pack.js'), 'self.citywalkRuntimePack=null')
  const files = {}
  for (const name of readdirSync('backend')) {
    if (
      !name.endsWith('.py') &&
      ![
        'walk_reference.json',
        'depth_policy.json',
        'steering_policy.json',
      ].includes(name)
    )
      continue
    if (['api.py', '__main__.py', 'research.py'].includes(name)) continue
    files['backend/' + name] = readFileSync(join('backend', name))
  }
  writeFileSync(join(out, 'citywalk.zip'), zipSync(files, { level: 6 }))
}
