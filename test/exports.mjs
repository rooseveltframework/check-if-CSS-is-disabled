// checks that every entry point in the exports map of package.json resolves to the function in both module systems; the browser tests only load the standalone bundle, so without this a build that exports the wrong thing would go unnoticed
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const entryPoints = ['check-if-css-is-disabled', 'check-if-css-is-disabled/min'] // a package can import itself by name, which goes through its exports map

test('import resolves every entry point to the function', async () => {
  for (const entryPoint of entryPoints) {
    const { default: checkIfCssIsDisabled } = await import(entryPoint)
    assert.equal(typeof checkIfCssIsDisabled, 'function', entryPoint)
  }
})

test('require resolves every entry point to the function', () => {
  for (const entryPoint of entryPoints) {
    assert.equal(typeof require(entryPoint), 'function', entryPoint)
  }
})
