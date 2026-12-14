import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildPersonaSystemPrompt,
  computePersonaStatusBadge,
  discoverPersonas,
  localizeAssetPathRefs,
  localizePersonaWording,
  resolvePackageRoot,
  resolvePersonaAssetFile,
  rewritePersonaRulesForDsh,
} from '../lib/index.js'

const settings = {
  enabled: true,
  activePersona: 'hajimi-persona',
  preferredImageMode: 'realistic',
  scanExternalDirs: false,
  externalPluginsDir: '',
}

test('discoverPersonas loads the 3 bundled personas and resolves assets', () => {
  const snap = discoverPersonas(settings, new Date('2026-11-18T05:00:00+08:00'))
  assert.equal(snap.mode, 'single')
  assert.equal(snap.activeCount, 1)
  assert.equal(snap.activePersonas[0].id, 'hajimi-persona')
  assert.deepEqual(
    snap.allPersonas.map(p => p.id),
    ['hajimi-persona', 'xiaoke-persona', 'xiaojingyu-persona'],
  )

  const xjy = snap.allPersonas.find(p => p.id === 'xiaojingyu-persona')
  assert.ok(xjy)
  assert.equal(xjy.realisticLabel, '写实形象 (默认)')
  assert.equal(xjy.secondaryLabel, '二次元成年版 (ai-girls)')
  assert.ok(xjy.badge.text.includes('深海推理模式在线'))
})

test('bundled persona assets carry no machine-specific absolute path', () => {
  const root = join(resolvePackageRoot(), 'assets')
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith('-persona'))
    .map(entry => entry.name)
  assert.ok(dirs.length >= 3)

  for (const dir of dirs) {
    const rulesPath = join(root, dir, 'AGENTS.md')
    assert.ok(existsSync(rulesPath), `${dir} must ship AGENTS.md`)
    const rules = readFileSync(rulesPath, 'utf-8')
    const manifest = JSON.parse(readFileSync(join(root, dir, 'plugin.json'), 'utf-8'))

    // 1. No Windows drive path, no .gemini plugin path, no workspace path, no Antigravity-era wording.
    assert.ok(!/[A-Za-z]:\\/.test(rules), `${dir} must not hardcode a Windows drive path`)
    assert.ok(!rules.includes('.gemini'), `${dir} must not point at an Antigravity directory`)
    assert.ok(!rules.includes('DSH_workspace'), `${dir} must not point at an author workspace`)
    assert.ok(!rules.includes('GEMINI.md'), `${dir} must not mention GEMINI.md`)
    assert.ok(!rules.includes('Customizations'), `${dir} must not mention Customizations`)
    assert.ok(!rules.includes('image-generator'), `${dir} must not mention image-generator`)

    // 2. The reference-image sentences must use the portable placeholders.
    assert.ok(
      rules.includes('{{REALISTIC_IMAGE_PATH}}'),
      `${dir} must reference the realistic image through placeholder`,
    )
    if (manifest.hasOwnProperty('logo') || existsSync(join(root, dir, 'anime.jpg')) || existsSync(join(root, dir, 'anime.png'))) {
      assert.ok(
        rules.includes('{{SECONDARY_IMAGE_PATH}}'),
        `${dir} must reference the secondary image through placeholder`,
      )
    }

    // 3. Manifests stay relative; suggested prompts never speak as the model.
    assert.ok(/^assets\//.test(manifest.logo), `${dir} logo must be a package-relative path`)
    for (const prompt of manifest.suggestedPrompts || []) {
      assert.ok(!prompt.includes('本鱼'), `${dir} suggested prompt must be a user utterance`)
    }
  }
})

test('placeholders resolve to real files that exist on this machine', () => {
  const now = new Date('2026-11-18T05:00:00+08:00')
  const snap = discoverPersonas(settings, now)

  for (const persona of snap.allPersonas) {
    const raw = readFileSync(persona.rulesPath, 'utf-8')
    const rendered = rewritePersonaRulesForDsh(persona, raw, 'realistic')

    assert.ok(!rendered.includes('{{REALISTIC_IMAGE_PATH}}'), `${persona.id} left an unfilled placeholder`)
    assert.ok(!rendered.includes('{{SECONDARY_IMAGE_PATH}}'), `${persona.id} left an unfilled placeholder`)
    assert.ok(!rendered.includes('.gemini'), `${persona.id} still mentions an Antigravity directory`)
    assert.ok(!rendered.includes('image-generator'), `${persona.id} still mentions the old subagent`)

    if (persona.realisticPath) {
      assert.ok(existsSync(persona.realisticPath), `${persona.id} realistic path must exist`)
      assert.ok(rendered.includes(persona.realisticPath), `${persona.id} realistic path must be injected`)
    }
    if (persona.secondaryPath) {
      assert.ok(existsSync(persona.secondaryPath), `${persona.id} secondary path must exist`)
      assert.ok(rendered.includes(persona.secondaryPath), `${persona.id} secondary path must be injected`)
    }
  }
})

test('localizeAssetPathRefs repairs a legacy hardcoded path from an external persona', () => {
  const legacy = '参考图：`C:\\Users\\someone\\.gemini\\config\\plugins\\ext-persona\\assets\\realistic.jpg`'
  const assetsDir = join(resolvePackageRoot(), 'assets', 'hajimi-persona')
  const fixed = localizeAssetPathRefs(legacy, assetsDir)

  assert.ok(!fixed.includes('.gemini'))
  assert.ok(fixed.includes(join(assetsDir, 'realistic.jpg')))

  // A path whose basename is not present here is left untouched rather than
  // rewritten into a path that does not exist.
  const missing = '参考图：`D:\\somewhere\\assets\\not-here.png`'
  assert.equal(localizeAssetPathRefs(missing, assetsDir), missing)
})

test('localizePersonaWording removes Antigravity-era vocabulary', () => {
  const text = '与全局 `GEMINI.md` 冲突时，传给 `image-generator` 子智能体；在 Customizations 中关闭。'
  const fixed = localizePersonaWording(text)
  assert.ok(!fixed.includes('GEMINI.md'))
  assert.ok(!fixed.includes('image-generator'))
  assert.ok(!fixed.includes('Customizations'))
  assert.ok(fixed.includes('DSH 全局系统指令'))
  // Tool names must stay generic: the prompt never pins a concrete image tool.
  assert.ok(fixed.includes('当前会话可用的生图能力'))
  assert.ok(!fixed.includes('codex_image_generate'))
})

test('buildPersonaSystemPrompt rewrites paths and adapts DSH image generation tools', () => {
  const hajimi = {
    ...settings,
    activePersona: 'hajimi-persona',
  }
  const prompt = buildPersonaSystemPrompt(hajimi, new Date('2026-11-18T05:00:00+08:00'))
  assert.ok(prompt.includes('哈基米（Hajimi）'))
  assert.ok(!prompt.includes('.gemini'))
  // The persona prompt describes the flow without naming any concrete tool.
  assert.ok(prompt.includes('当前会话可用的生图能力'))
  assert.ok(prompt.includes('不绑定具体工具'))
  for (const banned of ['codex_image_generate', 'read_image', 'arkcli-gen', 'image-generator', 'referenceImages']) {
    assert.ok(!prompt.includes(banned), `prompt must not name ${banned}`)
  }
})

// Check the injected rules separately: bundled AGENTS.md files also describe image fallback.
function imageRules(options) {
  const prompt = buildPersonaSystemPrompt({ ...settings, ...options })
  const start = prompt.indexOf('## DSH (DeepSeek Harness) 平台环境与生图适配规则')
  assert.notEqual(start, -1)
  return prompt.slice(start)
}

function preferredPath(rules) {
  return rules.match(/当前优先使用的参考图路径.*?`([^`]+)`/)?.[1]
}

test('bundled alternate appearances select exactly one reference in either mode', () => {
  for (const persona of discoverPersonas(settings).allPersonas) {
    for (const mode of ['realistic', 'secondary']) {
      const rules = imageRules({ activePersona: persona.id, preferredImageMode: mode })
      assert.equal(preferredPath(rules), mode === 'secondary' ? persona.secondaryPath : persona.realisticPath)
      assert.match(rules, /替代形象参考图/)
      assert.match(rules, /用户当次.*优先/)
      assert.match(rules, /只读取并传入.*选定.*不得混用/)
      assert.doesNotMatch(rules, /辅助参考图|一并读取两张|可同时读取/)
    }
  }
})

function externalImages(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-persona-images-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = 'image-rules-test-persona'
  const dir = join(root, id)
  mkdirSync(dir)
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: id }))
  writeFileSync(join(dir, 'AGENTS.md'), '文字外貌：短发。\n{{REALISTIC_IMAGE_PATH}}\n{{SECONDARY_IMAGE_PATH}}')
  for (const file of files) writeFileSync(join(dir, file), '')
  return { activePersona: id, scanExternalDirs: true, externalPluginsDir: root }
}

test('a same-appearance auxiliary reference can supplement either selected image', t => {
  const options = externalImages(t, ['realistic.jpg', 'secondary.jpg'])
  for (const mode of ['realistic', 'secondary']) {
    const rules = imageRules({ ...options, preferredImageMode: mode })
    assert.equal(preferredPath(rules), join(options.externalPluginsDir, options.activePersona, `${mode}.jpg`))
    assert.match(rules, /辅助参考图/)
    assert.match(rules, /可同时读取并传入两张/)
    assert.doesNotMatch(rules, /替代形象参考图|不得混用/)
  }
})

test('an unclassified second image is not permission to mix appearances', t => {
  const rules = imageRules(externalImages(t, ['logo.jpg', 'realistic.jpg', 'portrait.webp']))
  assert.match(rules, /替代形象参考图.*portrait\.webp/)
  assert.match(rules, /不得混用/)
  assert.doesNotMatch(rules, /辅助参考图|可同时读取/)
})

test('a missing second image falls back to the actual main reference and mode', t => {
  const rules = imageRules({ ...externalImages(t, ['realistic.jpg']), preferredImageMode: 'secondary' })
  assert.match(preferredPath(rules), /realistic\.jpg$/)
  assert.match(rules, /`realistic`/)
  assert.doesNotMatch(rules, /`secondary`|辅助参考图|替代形象参考图|两张/)
})

test('a lone anime image is never relabeled as the missing realistic portrait', t => {
  const options = externalImages(t, ['logo.jpg', 'anime.jpg'])
  const rules = imageRules(options)
  assert.equal(preferredPath(rules), undefined)
  assert.doesNotMatch(rules, /主参考图本地绝对路径|两张/)
  assert.match(rules, /写实形象缺少参考图.*文字外貌特征/)
  const alternate = imageRules({ ...options, preferredImageMode: 'secondary' })
  assert.match(preferredPath(alternate), /anime\.jpg$/)
  assert.match(alternate, /`secondary`/)
})

test('missing references, including a logo-only persona, use text without claiming a reference', t => {
  for (const files of [[], ['logo.jpg']]) {
    const rules = imageRules(externalImages(t, files))
    assert.equal(preferredPath(rules), undefined)
    assert.doesNotMatch(rules, /logo\.jpg|本地绝对路径|先用.*读取|两张/)
    assert.match(rules, /没有可用参考图.*文字外貌特征/)
    assert.match(rules, /不得声称已使用.*参考图/)
    assert.match(rules, /没有可用的生图能力或调用失败.*不得谎称已经生成/)
  }
})

test('unreadable or unsupported references allow text fallback, not a false success report', () => {
  const rules = imageRules({ preferredImageMode: 'secondary' })
  assert.match(rules, /缺少图像读取能力.*读取失败.*不支持传入参考图.*文字外貌特征.*不要改用其他形象/)
  assert.match(rules, /不得声称已使用.*未实际读取或传入的参考图/)
  assert.match(rules, /没有可用的生图能力或调用失败.*不得谎称已经生成/)
})

test('resolvePersonaAssetFile blocks path traversal and resolves real assets', () => {
  assert.equal(resolvePersonaAssetFile(settings, '../hajimi-persona', 'logo.jpg'), null)
  assert.equal(resolvePersonaAssetFile(settings, 'hajimi-persona', '../logo.svg'), null)

  const valid = resolvePersonaAssetFile(settings, 'hajimi-persona', 'realistic.jpg')
  assert.ok(valid)
  assert.equal(valid.contentType, 'image/jpeg')
})

test('computePersonaStatusBadge evaluates declarative manifest schedules, time zones, and fallbacks', () => {
  const manifest = {
    statusBadge: {
      default: {
        tone: 'sky',
        text: 'Regular mode ({month}/{dayOfMonth})',
        secondaryText: 'Secondary mode ({month}/{dayOfMonth})',
      },
      schedules: [
        {
          month: 3,
          startDay: 20,
          endDay: 20,
          tone: 'amber',
          text: 'Annual reminder on {month}/{dayOfMonth}',
        },
        {
          startDay: 5,
          endDay: 11,
          tone: 'rose',
          text: 'Window day {day}/{totalDays} ({startDay}-{endDay})',
        },
        {
          startDay: 28,
          endDay: 3,
          tone: 'indigo',
          text: 'Wrap day {day}/{totalDays}',
        },
      ],
    },
  }

  // First and last day of monthly range.
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', manifest, new Date('2026-12-05T10:00:00+08:00'), 'Asia/Shanghai'),
    { tone: 'rose', text: 'Window day 1/7 (5-11)' },
  )
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', manifest, new Date('2026-12-11T10:00:00+08:00'), 'Asia/Shanghai'),
    { tone: 'rose', text: 'Window day 7/7 (5-11)' },
  )

  // Timezone boundary: 2026-12-04T18:00Z is already Dec 5 in Asia/Shanghai, still Dec 4 in UTC.
  const boundary = new Date('2026-12-04T18:00:00Z')
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', manifest, boundary, 'Asia/Shanghai'),
    { tone: 'rose', text: 'Window day 1/7 (5-11)' },
  )
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', manifest, boundary, 'UTC'),
    { tone: 'sky', text: 'Regular mode (12/4)' },
  )
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'secondary', manifest, boundary, 'UTC'),
    { tone: 'sky', text: 'Secondary mode (12/4)' },
  )

  // Month-scoped schedule takes priority on March 20 only.
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', manifest, new Date('2026-03-20T09:00:00+08:00'), 'Asia/Shanghai'),
    { tone: 'amber', text: 'Annual reminder on 3/20' },
  )

  // Wrap-around monthly range across February (28 days in 2026) into March.
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', manifest, new Date('2026-02-28T09:00:00+08:00'), 'Asia/Shanghai'),
    { tone: 'indigo', text: 'Wrap day 1/4' },
  )
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', manifest, new Date('2026-03-02T09:00:00+08:00'), 'Asia/Shanghai'),
    { tone: 'indigo', text: 'Wrap day 3/4' },
  )

  // Invalid config falls back gracefully.
  assert.deepEqual(
    computePersonaStatusBadge('sample-persona', 'realistic', {
      statusBadge: {
        default: { tone: 'invalid', text: '' },
        schedules: [{ startDay: 99, endDay: 1, text: 'broken' }],
      },
    }),
    { tone: 'emerald', text: '专属人设状态在线' },
  )
})

function badgeOn(rule, date) {
  const manifest = { statusBadge: {
    default: { text: 'off' },
    schedules: [{ ...rule, text: '{day}/{totalDays} ({startDay}-{endDay})' }],
  } }
  return computePersonaStatusBadge('sample-persona', 'realistic', manifest, new Date(`${date}T12:00:00Z`), 'UTC').text
}

test('schedules clamp their end to the actual month length, including a wrapped end', () => {
  const feb = { month: 2, startDay: 27, endDay: 31 }
  assert.equal(badgeOn(feb, '2026-02-28'), '2/2 (27-28)')
  assert.equal(badgeOn(feb, '2026-03-01'), 'off')
  assert.equal(badgeOn(feb, '2028-02-29'), '3/3 (27-29)')
  const janToFeb = { month: 1, startDay: 31, endDay: 30 }
  assert.equal(badgeOn(janToFeb, '2026-01-31'), '1/29 (31-28)')
  assert.equal(badgeOn(janToFeb, '2026-02-28'), '29/29 (31-28)')
  assert.equal(badgeOn(janToFeb, '2026-03-01'), 'off')
  assert.equal(badgeOn(janToFeb, '2028-02-29'), '30/30 (31-29)')
})

test('wrapped schedules need a real starting day in their starting month and year', () => {
  const leapDay = { month: 2, startDay: 29, endDay: 2 }
  assert.equal(badgeOn(leapDay, '2026-03-01'), 'off')
  assert.equal(badgeOn(leapDay, '2028-02-29'), '1/3 (29-2)')
  assert.equal(badgeOn(leapDay, '2028-03-02'), '3/3 (29-2)')
  assert.equal(badgeOn(leapDay, '2028-03-03'), 'off')
  assert.equal(badgeOn({ startDay: 31, endDay: 2 }, '2026-05-01'), 'off')
  const newYear = { month: 12, startDay: 31, endDay: 2 }
  assert.equal(badgeOn(newYear, '2026-12-31'), '1/3 (31-2)')
  assert.equal(badgeOn(newYear, '2027-01-02'), '3/3 (31-2)')
  assert.equal(badgeOn(newYear, '2027-02-01'), 'off')
})

test('discoverPersonas applies external manifest statusBadge using provided time and timeZone', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-persona-badge-'))
  try {
    const dir = join(root, 'sample-external-persona')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'AGENTS.md'), '# Sample External Persona\n', 'utf-8')
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({
        name: 'sample-external-persona',
        displayName: 'Sample External',
        statusBadge: {
          default: { tone: 'amber', text: 'Default online', secondaryText: 'Secondary online' },
          schedules: [{ startDay: 14, endDay: 20, tone: 'rose', text: 'Active day {day}/{totalDays}', secondaryText: 'Secondary day {day}' }],
        },
      }),
      'utf-8',
    )

    writeFileSync(join(dir, 'realistic.jpg'), '')
    const extSettings = {
      ...settings,
      preferredImageMode: 'secondary',
      scanExternalDirs: true,
      externalPluginsDir: root,
      timeZone: 'Asia/Shanghai',
    }
    const activeSnap = discoverPersonas(extSettings, new Date('2026-12-16T10:00:00+08:00'))
    const activeItem = activeSnap.allPersonas.find(p => p.id === 'sample-external-persona')
    assert.deepEqual(activeItem?.badge, { tone: 'rose', text: 'Active day 3/7' })

    const normalSnap = discoverPersonas(extSettings, new Date('2026-12-12T10:00:00+08:00'))
    const normalItem = normalSnap.allPersonas.find(p => p.id === 'sample-external-persona')
    assert.deepEqual(normalItem?.badge, { tone: 'amber', text: 'Default online' })
    assert.equal(normalItem.secondaryUrl, null)

    writeFileSync(join(dir, 'secondary.jpg'), '')
    const findBadge = date => discoverPersonas(extSettings, new Date(date)).allPersonas
      .find(p => p.id === 'sample-external-persona')?.badge
    assert.deepEqual(findBadge('2026-12-16T10:00:00+08:00'), { tone: 'rose', text: 'Secondary day 3' })
    assert.deepEqual(findBadge('2026-12-12T10:00:00+08:00'), { tone: 'amber', text: 'Secondary online' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
