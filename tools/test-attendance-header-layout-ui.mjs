// Offline geometry check: actual header/navigation/Ant Design markup and styles,
// with representative toolbars. No API, portal data, service or browser session.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const repo = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(path.join(repo, 'payroll-ui/package.json'))
const ts = require('typescript'), React = require('react'), { renderToStaticMarkup } = require('react-dom/server')
const { Button, Checkbox, Input, Select } = require('antd'), icons = require('@ant-design/icons')
const { StyleProvider, createCache, extractStyle } = require('@ant-design/cssinjs')
const h = React.createElement
const compile = file => ts.transpileModule(fs.readFileSync(path.join(repo, 'payroll-ui/src', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const load = file => { const exports = {}; new Function('exports', 'require', compile(file))(exports, name => name === './layout/AppPageHeader' ? header : name === './useOwnedPortalTarget' ? load('components/layout/useOwnedPortalTarget.ts') : require(name)); return exports }
const header = load('components/layout/AppPageHeader.tsx'), Navigation = load('components/AttendancePayrollNavigation.tsx').default
const css = ['index.css', 'OrganizationSetup.css', 'AppShell.css', 'components/PayrollLocationFlow.css', 'PageContentScroll.css'].map(file => fs.readFileSync(path.join(repo, 'payroll-ui/src', file), 'utf8')).join('\n')
const runtime = JSON.parse(fs.readFileSync(process.env.HRMS_PLAYWRIGHT_RUNTIME || 'C:/Users/APPC0024/Documents/Codex/2026-10-25/task/live-playwright-local/playwright-runtime-paths.json', 'utf8'))
process.env.PLAYWRIGHT_BROWSERS_PATH ||= runtime.browserPath
const { chromium } = await import(pathToFileURL(runtime.module).href)
const output = path.join(repo, 'outputs/attendance-header-layout-ui'); fs.mkdirSync(output, { recursive: true })

function fixture(view) {
  const cache = createCache(), render = node => renderToStaticMarkup(h(StyleProvider, { cache }, node))
  const field = (kind, caption, child) => h('label', { className: `attendance-review-field attendance-review-${kind}` }, h('span', null, caption), child)
  const policy = field('policy', 'Attendance policy', h(Select, { 'aria-label': 'Attendance policy', value: 1, options: [{ value: 1, label: 'NHIDCL October 2026 / saved attendance policy with a long name' }] }))
  const month = field('month', 'Payroll month', h(Input, { 'aria-label': 'Payroll month', type: 'month', value: '2026-10', readOnly: true }))
  const monthly = view === 'Monthly inputs'
  const views = h('div', { className: 'attendance-views' }, h('div', { role: 'tablist', 'aria-label': 'Attendance views', className: 'attendance-view-tabs' },
    ...['Monthly inputs', 'Date calendar', 'Location calendar'].map((name, i) => h(Button, { key: name, role: 'tab', 'aria-selected': name === view, icon: h([icons.TableOutlined, icons.CalendarOutlined, icons.EnvironmentOutlined][i]) }, name))))
  const options = monthly && h('div', { className: 'monthly-attendance-options' }, h(Checkbox, null, 'Allow pre-joining days'), h(Checkbox, null, 'Calculate overtime'))
  const tools = view !== 'Date calendar' && h(Button, { className: 'attendance-tools', icon: h(icons.ToolOutlined) }, 'Tools ', h(icons.DownOutlined))
  const controls = h('div', { className: monthly ? 'attendance-review-toolbar monthly-attendance-toolbar' : 'attendance-review-toolbar' },
    h('div', { className: 'attendance-review-controls' }, policy, month, options, monthly && tools),
    view === 'Location calendar' && h('div', { className: 'attendance-review-actions' }, tools, h(Button, { type: 'primary', icon: h(icons.CheckOutlined) }, 'Review (1)')))
  const client = h('label', { className: 'attendance-review-client' }, h('span', null, 'Client'), h(Select, { 'aria-label': 'Client', className: 'app-search-select', value: 7, options: [{ value: 7, label: 'NHIDCL · 296 employees' }] }))
  let heading = render(h(header.default, { workspace: 'attendance-review', title: 'Attendance Review', description: '', icon: h(icons.CalendarOutlined), breadcrumbs: [{ title: 'Leave & Attendance' }, { title: 'Attendance Review' }] }))
  const nav = render(h(Navigation, { onNavigate() {}, month: '2026-10', workLocationId: 0, employeeIds: [1, 2], busy: false, hasUnsavedChanges: false, canContinue: true }))
  heading = heading.replace('<span id="attendance-review-navigation-controls"></span>', `<span id="attendance-review-navigation-controls">${nav}</span>`)
    .replace('<span id="attendance-review-client-controls"></span>', `<span id="attendance-review-client-controls">${render(client)}</span>`)
    .replace('<span id="attendance-review-view-controls"></span>', `<span id="attendance-review-view-controls">${render(views)}</span>`)
    .replace('<span id="attendance-review-page-controls"></span>', `<span id="attendance-review-page-controls">${render(controls)}</span>`)
  const rows = Array.from({ length: 100 }, (_, i) => `<div>Employee ${i + 1} · Skilled · recorded attendance</div>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${extractStyle(cache)}<style>${css}</style><style>body{margin:0}.fixture-grid{flex:1;min-height:140px;overflow:auto;border:1px solid #e4e8ef}.fixture-grid>div{height:34px;padding:6px 10px;border-bottom:1px solid #edf0f5}.hrms-topbar-left{min-height:35px}.fixture-heading{font-weight:700;color:#075b8f}</style></head><body><div class="hrms-shell"><aside class="hrms-sidebar"><div class="hrms-sidebar-head">Frevo One</div><div class="hrms-sidebar-context">Attendance</div></aside><main class="hrms-main"><div class="hrms-topbar"><div class="hrms-topbar-left">Frevo One HR</div><div class="hrms-topbar-tools">Admin</div>${heading}</div><div class="hrms-content"><div class="hrms-page-body"><section class="pay-runs payroll-attendance-page"><section class="card payroll-location-attendance"><div class="attendance-review-readiness">100 employees · ${view}</div><div class="fixture-grid">${rows}</div></section></section></div></div></main></div></body></html>`
}

const browser = await chromium.launch({ headless: true }), page = await browser.newPage(), checks = []
await page.route('**/*', route => route.abort())
try {
  for (const view of ['Monthly inputs', 'Date calendar', 'Location calendar']) {
    const html = fixture(view)
    for (const [width, height] of [[1366, 768], [768, 1024], [390, 844]]) {
      await page.setViewportSize({ width, height }); await page.setContent(html)
      const result = await page.evaluate(() => {
        const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }
        const active = document.querySelector('[role="tab"][aria-selected="true"]')
        return { overflow: document.documentElement.scrollWidth > innerWidth + 1, client: rect('.attendance-review-client'), tabs: rect('.attendance-view-tabs'), next: rect('.attendance-next-payroll'),
          fields: [...document.querySelectorAll('.attendance-review-controls > *')].map(el => { const r = el.getBoundingClientRect(); return { x: r.x, right: r.right, y: r.y } }),
          controls: rect('.attendance-review-month'), grid: rect('.fixture-grid'), header: rect('.hrms-page-header'), active: active.innerText.trim(),
          highlighted: getComputedStyle(active).backgroundColor !== getComputedStyle(document.querySelector('[role="tab"][aria-selected="false"]')).backgroundColor }
      })
      assert.equal(result.overflow, false, `${view} ${width}: document overflow`)
      assert.equal(result.active, view)
      assert.ok(result.highlighted, `${view} ${width}: selected tab is distinct`)
      assert.ok(result.client.x >= 0 && result.client.right <= width + 1, `${view} ${width}: client remains reachable`)
      assert.ok(result.tabs.x >= 0 && result.tabs.right <= width + 1, `${view} ${width}: tabs are visible`)
      assert.ok(result.controls.y >= result.tabs.bottom - 1, `${view} ${width}: controls follow tabs`)
      assert.ok(result.next.x >= 0 && result.next.right <= width + 1, `${view} ${width}: navigation remains reachable`)
      assert.ok(result.fields.every(field => field.x >= 0 && field.right <= width + 1), `${view} ${width}: fields stay within viewport`)
      if (width > 820) assert.ok(result.controls.y < result.next.bottom && result.next.y < result.controls.bottom, `${view} ${width}: controls and navigation share a row`)
      assert.ok(result.grid.y + 140 <= height, `${view} ${width}: records remain usable`)
      if (width > 820) assert.ok(result.header.height <= 150, `${view} ${width}: compact desktop header`)
      const previousHeader = result.header.y
      assert.ok(await page.locator('.hrms-content').evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0 }), 'record list scrolls')
      assert.equal(await page.locator('.hrms-page-header').evaluate(el => el.getBoundingClientRect().y), previousHeader, 'record scrolling retains header actions')
      await page.screenshot({ path: path.join(output, `${view.toLowerCase().replaceAll(' ', '-')}-${width}.png`) })
      checks.push({ view, width, height, headerHeight: result.header.height, visibleGridHeight: Math.min(height - result.grid.y, result.grid.height) })
    }
  }
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ checks, networkAccess: false, serviceWrites: 0 }, null, 2))
  console.log(JSON.stringify({ checks, screenshots: output, serviceWrites: 0 }, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png') })
  throw error
} finally { await browser.close() }
