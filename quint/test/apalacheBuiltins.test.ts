import { assert } from 'chai'
import { describe, it } from 'mocha'
import { defineBuiltinsForApalache } from '../src/apalacheBuiltins'
import { flattenModules } from '../src/flattening/fullFlattener'
import { newIdGenerator } from '../src/idGenerator'
import { IRVisitor, walkModule } from '../src/ir/IRVisitor'
import { QuintApp, QuintModule, QuintOpDef } from '../src/ir/quintIr'
import { QuintError } from '../src/quintError'
import { parse } from '../src/parsing/quintParserFrontend'
import { SourceLookupPath } from '../src/parsing/sourceResolver'
import { analyzeModules } from '../src/quintAnalyzer'

describe('defineBuiltinsForApalache', () => {
  function define(text: string, main: string) {
    const idGen = newIdGenerator()
    const path: SourceLookupPath = { normalizedPath: 'fake_path', toSourceName: () => 'fake_path' }
    const { modules, table, sourceMap, errors } = parse(idGen, 'fake_location', path, text)
    assert.isEmpty(errors)
    const [analysisErrors, analysis] = analyzeModules(table, modules)
    assert.isEmpty(analysisErrors)
    const flat = flattenModules(modules, table, idGen, sourceMap, analysis)
    const module = flat.flattenedModules.find(m => m.name === main)!
    return { module, result: defineBuiltinsForApalache(module, flat.flattenedTable, flat.flattenedAnalysis, idGen) }
  }

  function appsOf(module: QuintModule): QuintApp[] {
    const apps: QuintApp[] = []
    const visitor: IRVisitor = { enterApp: app => apps.push(app) }
    walkModule(visitor, module)
    return apps
  }

  const builtins = ['allListsUpTo', 'getOnlyElement', 'foldr', 'q::debug']

  it('redirects the built-ins used in an instance to definitions that have types', () => {
    const text = `module M {
      const C: Set[int]
      pure val a = C.allListsUpTo(2)
      pure val b = C.getOnlyElement()
      pure val c = [1, 2].foldr(0, (e, acc) => e + acc)
      pure val d = q::debug("d", 1)
    }

    module Main {
      import M(C = Set(1)).*
      val total = a.size() + b + c + d
    }`
    const { result } = define(text, 'Main')

    assert.isTrue(result.isRight())
    const { modules, table, types } = result.unwrap()
    const apps = appsOf(modules[0])
    assert.isEmpty(apps.filter(app => builtins.includes(app.opcode)))

    const defined = ['q::allListsUpTo', 'q::getOnlyElement', 'q::foldr', 'q::debugValue']
    assert.sameMembers(
      modules[0].declarations.slice(0, 4).map(d => (d.kind === 'def' ? d.name : d.kind)),
      defined
    )
    defined.forEach(name => {
      const app = apps.find(a => a.opcode === name)!
      const def = table.get(app.id)!
      const moduleDef = modules[0].declarations.find(d => d.kind === 'def' && d.name === name) as QuintOpDef
      assert.deepEqual((def as QuintOpDef).expr, moduleDef.expr)
      assert.isTrue(types.has(def.id))
    })
  })

  it('adds only the definitions that the module uses', () => {
    const { result } = define(`module Main { val v = [1].foldr(0, (e, acc) => e + acc) }`, 'Main')

    const names = result.unwrap().modules[0].declarations.map(d => (d.kind === 'def' ? d.name : d.kind))
    assert.sameMembers(names, ['q::foldr', 'v'])
  })

  it('leaves a module without these built-ins unchanged', () => {
    const { module, result } = define(`module Main { val v = Set(1).size() }`, 'Main')

    assert.strictEqual(result.unwrap().modules[0], module)
  })

  it('reports a conflict with a user definition of the same name', () => {
    const text = `module Main {
      pure def q::foldr(l: List[int]): int = 0
      val v = [1].foldr(q::foldr([]), (e, acc) => e + acc)
    }`
    const { result } = define(text, 'Main')

    assert.isTrue(result.isLeft())
    assert.include(
      (result.value as QuintError[])[0].message,
      "The prefix 'q::' is reserved for Quint's own definitions."
    )
  })
})
