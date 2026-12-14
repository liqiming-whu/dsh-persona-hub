import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Context, Service } from '@deepseek-ai/cordis'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const client = manifest.exports['./client']
const artifact = path => new URL(path, new URL('../', import.meta.url))

test('the shipped client factory registers the five RC1 seats and releases them on unload', async () => {
  const modules = []
  runInNewContext(readFileSync(artifact(client.default), 'utf8'), {
    window: { __ModuleLoader__: { load: entry => modules.push(entry) } },
  }, { filename: client.default, timeout: 2000 })
  assert.equal(modules.length, 1)
  assert.equal(modules[0].id, manifest.name)
  const require = createRequire(import.meta.url)
  const plugin = modules[0].factory(id => {
    assert.ok(['react', 'react/jsx-runtime', 'react/jsx-dev-runtime'].includes(id), `unexpected browser import: ${id}`)
    return require(id)
  })

  const ctx = new Context()
  const slots = new Map()
  const tabs = new Map()
  // Model already-declared seats. As with RC1's SlotRegistry, Cordis binds this.ctx
  // to the calling plugin, so the real fiber owns each injection's disposer.
  class Slots extends Service {
    inject(name, register) {
      const dispose = this.ctx.effect(register)
      assert.ok(slots.has(name), `missing occupant of ${name}`)
      return dispose
    }
    register(options, component) {
      assert.equal(typeof component, 'function')
      assert.ok(!slots.has(options.name))
      slots.set(options.name, options)
      return () => { slots.delete(options.name) }
    }
  }
  new Slots(ctx, 'slots')
  ctx.provide('sidebarRightTabs', {
    register(definition) {
      tabs.set(definition.kind, definition)
      return () => { tabs.delete(definition.kind) }
    },
  })
  let watching = false
  ctx.provide('configForms', {
    whileServed(namespaces, register) {
      assert.deepEqual([...namespaces], ['persona-hub'])
      watching = true
      const release = register(new Set(namespaces))
      return () => { watching = false; return release() }
    },
  })

  const fiber = ctx.plugin(plugin)
  try {
    await fiber.await()
    assert.equal(watching, true)
    assert.equal(tabs.size, 1)
    const tab = tabs.get('persona-hub')
    assert.equal(tab.id, manifest.name)
    assert.ok(renderToStaticMarkup(React.createElement(tab.guide[0].icon)))
    assert.equal(slots.size, 5)
    assert.equal(slots.get('conversation.session.header.actions').id, 'persona-hub-session-persona')
    assert.equal(slots.get('sidebar.footer.action').id, 'persona-hub-sidebar-card')
    assert.equal(slots.get('sidebar.right.pane.tab').key, tab.id)
    assert.equal(slots.get('sidebar.right.pane.tab.title').key, tab.id)
    assert.equal(slots.get('settings.section').id, 'persona-hub')
  } finally {
    await fiber.dispose()
  }
  assert.equal(watching, false)
  assert.equal(tabs.size, 0)
  assert.equal(slots.size, 0)
})

test('client types expose the plugin as a declaration module, not a browser factory', () => {
  const path = fileURLToPath(artifact(client.types))
  const program = ts.createProgram([path], { module: ts.ModuleKind.NodeNext, noEmit: true, types: [] })
  const file = program.getSourceFile(path)
  assert.ok(file?.isDeclarationFile)
  const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
  assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), [])
  assert.ok(ts.isExternalModule(file))
  const checker = program.getTypeChecker()
  const names = checker.getExportsOfModule(checker.getSymbolAtLocation(file)).map(symbol => symbol.getName())
  for (const name of ['apply', 'inject']) assert.ok(names.includes(name), `missing declaration: ${name}`)
})
