import { atlas } from './recall.ts'
import { readProjectHistory } from './project-history.ts'
import { availableAgentMemory, readAgentMemory } from './agent-memory.ts'
import { memoryChoices, saveChoices } from './memory-import.ts'
import { ProjectIndex, recommend, discoverProjects } from './projects.ts'
import { terminal } from './domain.ts'
import { Team } from './team.ts'
import { desktopHost } from './desktop.ts'
import { androidBridge } from './android-bridge.ts'
import { wechatConnect } from './wechat-connect.ts'
import { bundledWeFlow } from './bundled-weflow.ts'
import { weflowConnection } from './weflow.ts'
import { readChat } from './chat-read.ts'
import { chatLogin } from './chat-login.ts'
import { chatHost } from './chat-host.ts'
import { senseHost } from './sense-host.ts'
import { Sense } from './sense.ts'
import { careHost } from './care-host.ts'
import { Initiative } from './initiative.ts'
import { Concerns } from './concerns.ts'
import { Patrol } from './patrol.ts'
import { PatrolHost } from './patrol-host.ts'
import { selection, ProjectError } from './project-types.ts'
import { inspectAsync,inspectVersion } from './project-io.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { Engine, Conflict } from './engine.ts'
import { notifyDecision } from './decision-notification.ts'
import { collect } from './flow.ts'
import { readPublic } from './public-web.ts'
import { Codex, probe } from './codex.ts'
import { scan } from './inbox.ts'
import type { Agent } from './codex.ts'

process.umask(0o077)
const home = resolve(process.env.OPENGOD_HOME || join(homedir(), '.opengod'))
const port = Number(process.env.PORT || 5279)
const host = '127.0.0.1:' + port
const origin = 'http://' + host
const test = process.env.OPENGOD_TEST === '1' && !!process.env.OPENGOD_HOME
const feedback = process.env.OPENGOD_INBOX ? resolve(process.env.OPENGOD_INBOX) : null
mkdirSync(home, { recursive: true, mode: 0o700 })
const lock = new DatabaseSync(join(home, 'owner.sqlite'))
try {
  lock.exec('BEGIN EXCLUSIVE')
} catch {
  throw Error('该数据目录已有 OpenGod 服务运行')
}
const agent: Agent = test
  ? new (await import('../tests/fake.ts')).Fake()
  : new Codex(join(realpathSync(home), 'runs'))
const engine = new Engine(join(home, 'store.sqlite'), agent, home, test ? undefined : notifyDecision)
const team = new Team(engine.db, join(realpathSync(home), 'runs'))
if (agent instanceof Codex) agent.team = team
if(!test || process.env.OPENGOD_TEST_PUBLIC_WEB==='1') engine.publicReader=readPublic
engine.agentHold = (item) => team.hold(item)
const codexInfo = () => test ? { ok: true, version: '模拟测试' } :
  team.enabled('codex') ? probe() : { ok: false, version: 'Codex 已关闭' }
let info = codexInfo()
const feed = senseHost(engine)
const sense = new Sense(feed.port, test ? undefined : notifyDecision)
const mobile = process.platform==='darwin'?androidBridge(home,feed,()=>!engine.paused&&!engine.stopped&&sense.isEnabled()):undefined
if(!test) await mobile?.restore()
const contents = fileURLToPath(new URL('../../../', import.meta.url))
const bundledMac = process.platform === 'darwin' && process.execPath === join(contents, 'Helpers', 'node')
const component = test ? undefined : bundledWeFlow()
const weflow = weflowConnection(home, component)
const chats = chatHost(
  engine,
  sense,
  feed,
  test
    ? async () => ({ messages: [], scanned: 0 })
    : (source, now, signal) =>
        source === '微信自动同步' ? weflow.read(now, signal) : readChat(source, now, signal)
)
const desktop = desktopHost(engine,sense,feed,
  () => chats.state().some(row=>row.source==='微信后台'&&row.enabled),
  test ? async()=>({nc:'ok',notices:[]}) : undefined)
const canStartAlone = () => !chats.state().some(row=>row.enabled) && !mobile?.state().paired && !feed.port.snapshot().sources.length
const wx = wechatConnect(
  component,
  () => !engine.paused && !engine.stopped && sense.isEnabled(),
  (grant) => {
    weflow.save(grant)
    chats.enable({ source: '微信自动同步', enabled: false })
    chats.enable({ source: '微信自动同步', enabled: true })
  }
)
// Do not include task titles, goals or notification text in model health signals.
function waitingForCodex(records: import('./domain.ts').Item[]) {
  if (team.enabled('codex')) return []
  return records
    .filter(i => i.status === 'queued' && !i.attempt && i.thread?.mode !== 'talk' &&
      !i.project?.ready && !i.project?.retest && !(i.stage === 'review' && i.spec.source) &&
      !(team.automatic && i.origin === '手动协作' && !i.project && !i.spec.source))
    .map(i => i.id)
}
engine.dialogue.mind.signals = () => {
  const signals: string[] = []
  const d = desktop.state()
  if (sense.isEnabled() && d.enabled && d.access === 'denied')
    signals.push('桌面通知感知开关已开，但系统辅助功能权限被拒绝')
  if (!team.enabled('codex')) {
    const waiting = waitingForCodex(engine.list()).length
    if (waiting)
      signals.push('Codex 已关闭，' + waiting + ' 件仅限 Codex 的事项正在等待；禁止更改授权、开关或转发事项')
  }
  return signals
}
const chatAuth = chatLogin((source) => void chats.check(source), test)
const initiative = new Initiative(careHost(engine))
const concerns = new Concerns(engine.db)
engine.attention.origin=()=>team.automatic?'手动协作':'手动交代'
engine.attention.signals=()=>sense.isEnabled()?sense.state().items.slice(0,12).map(x=>[x.source,x.kind,x.category,new Date(x.at).toISOString().slice(0,16)].join(' · ')):[]
engine.attention.notify=()=>{
  if(!test&&process.platform==='darwin')execFile('/usr/bin/osascript',['-e','display notification "有新进展，打开对话查看。" with title "OpenGod"'],{timeout:5000},()=>{})
}
engine.db.exec('CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,title TEXT)')
const patrolHost = new PatrolHost(engine)
const patrol = new Patrol(patrolHost)
const fixtureHome = test && process.env.OPENGOD_TEST_PROJECTS === '1' ? realpathSync(join(home,'../fixture-home')) : undefined
// In test mode a missing fixture must never fall back to the signed-in user's home.
const agentHome = test ? fixtureHome ?? home : homedir()
const memoryEnabled = () => engine.dialogue.enabled('ignorePreferences')
let memoryAgents: string[] = []
async function detectMemoryAgents() {
  memoryAgents = memoryEnabled() ? await availableAgentMemory(agentHome) : []
}
await detectMemoryAgents()
const projects = new ProjectIndex(test ? signal=>fixtureHome?discoverProjects(signal,fixtureHome):Promise.resolve([]) : discoverProjects)
const discoverable = () => (!test || !!fixtureHome) && process.platform === 'darwin' && engine.dialogue.enabled('ignorePreferences') && engine.dialogue.enabled('ignoreInitiative')
const discoveryOn = () => discoverable() && engine.dialogue.enabled('ignoreProjects')
function refreshProjects(){
  if (!discoveryOn() || engine.stopped) projects.clear()
  else if(!engine.paused) void projects.refresh(true)
}
// Reuse is opt-in and limited to this process, project identity, branch and snapshot.
const readGrants=new Map<string,{until:number;digest:string;branch:string}>()
function activeReads(){
  if(!discoveryOn()||!team.enabled('codex'))readGrants.clear()
  for(const [id,g] of readGrants)if(g.until<=Date.now())readGrants.delete(id)
  return Object.fromEntries([...readGrants].map(([id,g])=>[id,g.until]))
}
function projectActivity(records:ReturnType<Engine['list']>){
  const patrols=patrol.list()
  const busy=records.flatMap(i=>i.project&&!terminal(i.status)?[i.project.config.root]:[])
  busy.push(...patrols.filter(p=>p.active).map(p=>p.root))
  const enabled=discoveryOn()
  const rows=enabled ? projects.rows : []
  return {enabled,available:discoverable(),scanning:projects.scanning,rows,reads:activeReads(),
    candidate:recommend(rows,busy,[...patrols,...records.flatMap(i=>i.project?.discovery&&terminal(i.status)?[{root:i.project.config.root,updated:i.updated}]:[])])?.id}
}
refreshProjects()
setInterval(refreshProjects,30000).unref()
const key = randomBytes(32).toString('hex')
const assets: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/app.css': ['app.css', 'text/css']
}
const samples = fileURLToPath(new URL('../examples/feedback', import.meta.url))
let issues: string[] = [],
  nextScan = 0
function poll() {
  if (!feedback || engine.paused || Date.now() < nextScan) return
  nextScan = Date.now() + 30000
  try {
    issues = scan(engine, feedback).issues
  } catch {
    issues = ['目录不可用或超过 50 个文件']
  }
}
const api = createServer(async (req, res) => {
  const path = req.url || '/'
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  )
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  const json = (data: unknown, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  }
  if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== origin) ||
    req.headers['sec-fetch-site'] === 'cross-site'
  )
    return json({ error: '仅允许本地访问' }, 403)
  try {
    if (req.method === 'GET' && path === '/favicon.ico') {
      res.writeHead(204)
      return res.end()
    }
    if (req.method === 'GET' && Object.hasOwn(assets, path)) {
      const [file, type] = assets[path]
      const body = readFileSync(new URL('../dist/' + file, import.meta.url))
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
      return res.end(body)
    }
    if (req.method === 'GET' && path === '/api/session') return json({ key })
    if (req.headers['x-opengod'] !== key) return json({ error: '页面已失效，请刷新' }, 403)
    if (req.method === 'GET' && path === '/api/sense/status') {
      const { enabled, paused } = sense.state()
      return json({ enabled, paused })
    }
    if (req.method === 'GET' && path === '/api/state') {
      const records = engine.list().filter(i=>!i.thread?.folded&&!i.thread?.pulse)
      const memory = engine.dialogue.memory(true)
      return json({
        rooms:engine.db.prepare('SELECT id,title FROM rooms ORDER BY rowid').all(),
        attention:{tracks:engine.attention.list().filter(w=>w.origin===engine.attention.origin()),notes:engine.attention.notes().filter(n=>n.origin===engine.attention.origin())},
        items: records.filter(i=>i.thread?.mode!=='talk'),
        messages: records.filter(i=>i.thread?.mode==='talk'),
        memory: {...memory, agents:memoryEnabled() ? memoryAgents : [], projects:engine.dialogue.knowledge.list()},
        activity: projectActivity(records),
        release: '0.7.0',
        waitingForCodex: waitingForCodex(records),
        team: team.state(),
        usage: team.itemUsage(),
        patrols: patrol.list(),
        concerns: concerns.list(),
        initiative: initiative.state(),
        sense: sense.state(),
        chats: chats.state(),
        desktop: {...desktop.state(), bundledMac, standalone:sense.isEnabled()||canStartAlone()},
        android: mobile?.state(),
        bundledWeFlow: !!component,
        wechat: component ? { stage: wx.state(), configured: weflow.configured() } : undefined,
        paused: engine.paused,
        info,
        watch: feedback ? { nextScan, issues } : null
      })
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers['content-type'] !== 'application/json'
    )
      return json({ error: '请求无效' }, 403)
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      body += chunk
      if (body.length > 48000) return json({ error: '内容过长' }, 413)
    }
    const input = JSON.parse(body)
    switch (path) {
      case '/api/team/settings': {
        const { name, on } = z
          .strictObject({ name: z.enum(['automatic', 'metering', 'codex', 'devin', 'gemini']), on: z.boolean() })
          .parse(input)
        if(name==='automatic'&&team.automatic!==on||name==='codex'&&!on)engine.attention.cancel()
        team.set(name, on)
        if(name==='codex'&&!on)readGrants.clear()
        if (name === 'codex') info = codexInfo()
        return json({ ok: true })
      }
      case '/api/team/refresh': {
        z.strictObject({}).parse(input)
        if (!test) await team.refresh()
        return json({ ok: true })
      }
      case '/api/desktop/enable': {
        const {enabled}=z.strictObject({enabled:z.boolean()}).parse(input)
        if(enabled&&!sense.isEnabled()){
          if(!canStartAlone())throw new Conflict('已有其他来源，请先恢复主动发现')
          sense.enable(true)
        }
        desktop.enable(enabled)
        return json({ok:true})
      }
      case '/api/desktop/permission': {
        const { action } = z.strictObject({ action: z.enum(['settings', 'reveal']) }).parse(input)
        const current = desktop.state()
        if (test || process.platform !== 'darwin' || !sense.isEnabled() || engine.paused ||
            !current.enabled || current.access !== 'denied')
          throw new Conflict('当前无需打开授权引导，请检查通知感知状态。')
        // Only fixed targets from our own bundle. The browser cannot supply a path or URL.
        const run = promisify(execFile)
        const options = { timeout: 6000, maxBuffer: 8192 }
        if (action === 'reveal' && !bundledMac) throw new Conflict('源码版请查看启动服务的终端应用。')
        try {
          if (action === 'reveal') {
            await run('/usr/bin/open', ['-R', resolve(contents, '..')], options)
          } else if (bundledMac) {
            await run(join(contents, 'MacOS', 'OpenGod'), ['--accessibility-settings'], options)
          } else {
            await run('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'], options)
          }
        } catch {
          throw new Conflict(action === 'reveal' ? '未能打开访达，请检查当前应用的位置。' :
            '请手动打开「系统设置 → 隐私与安全性 → 辅助功能」。')
        }
        return json({ ok: true })
      }
      case '/api/desktop/check':
        z.strictObject({}).parse(input)
        await desktop.check()
        return json({ok:true})
      case '/api/android/start':
      case '/api/android/install': {
        const {ip}=z.strictObject({ip:z.string().max(15)}).parse(input)
        if (!mobile||test||engine.paused||!sense.isEnabled())throw new Conflict('请在 Mac 上开启主动发现并恢复调度')
        try {return json(await (path.endsWith('install')?mobile.install(ip):mobile.start(ip)))}
        catch {throw new Conflict('未能准备二维码，请检查局域网地址和端口，刷新后重试')}
      }
      case '/api/android/disconnect':
        z.strictObject({}).parse(input)
        mobile?.forget()
        return json({ok:true})
      case '/api/android/end-download':
        z.strictObject({}).parse(input)
        mobile?.stopDownload()
        return json({ok:true})
      case '/api/chat/login':
        if (
          engine.paused ||
          !sense.isEnabled() ||
          !chats.state().some((r) => r.enabled && r.source === input?.source)
        )
          throw new Conflict('请先启用对应来源和主动发现')
        return json(await chatAuth.execute(input))
      case '/api/chat/wechat/start':
        wx.begin(input)
        return json({ ok: true })
      case '/api/chat/wechat/cancel':
        wx.cancel()
        return json({ ok: true })
      case '/api/chat/wechat/finish':
        await wx.finish(input)
        return json({ ok: true })
      case '/api/chat/weflow/open':
      case '/api/chat/weflow':
        if (
          engine.paused ||
          !sense.isEnabled() ||
          !chats.state().some((r) => r.source === '微信自动同步' && r.enabled)
        )
          throw new Conflict('请先开启主动发现和微信自动同步')
        if (path === '/api/chat/weflow/open') {
          z.strictObject({}).parse(input)
          if (!component) throw new Conflict('请使用含微信组件的 OpenGod.app')
          try {
            await component.open()
          } catch {
            throw new Conflict('未能打开内置微信组件，请检查应用完整性')
          }
          return json({ ok: true })
        }
        if (input?.bundled && !component) throw new Conflict('当前版本没有内置微信组件')
        weflow.save(input)
        chats.enable({ source: '微信自动同步', enabled: false })
        chats.enable({ source: '微信自动同步', enabled: true })
        return json({ ok: true })
      case '/api/chat/enable':
        chats.enable(input)
        if (input.source === '微信自动同步' && !input.enabled) {
          wx.cancel()
          weflow.remove()
        }
        if (!input.enabled) chatAuth.close(input.source)
        return json({ ok: true })
      case '/api/chat/check':
        chats.manual(input)
        return json({ ok: true })
      case '/api/sense/enable':
        wx.cancel()
        chatAuth.close()
        desktop.close()
        chats.close()
        sense.enable(z.strictObject({ enabled: z.boolean() }).parse(input).enabled)
        return json({ ok: true })
      case '/api/sense/feedback':
        sense.feedback(input)
        return json({ ok: true })
      case '/api/sense/sync':
        if (
          (input?.source === 'Gmail' || input?.source === 'Google 日历') &&
          (!sense.state().enabled || engine.paused)
        )
          return json({ error: '同步已关闭或暂停' }, 409)
        return json(feed.sync(input))
      case '/api/initiative/enable':
        initiative.enable(z.strictObject({ enabled: z.boolean() }).parse(input).enabled)
        return json({ ok: true })
      case '/api/dialogue/revisit': {
        const {id, days} = z.strictObject({id:z.uuid(), days:z.union([z.literal(1),z.literal(7)])}).parse(input)
        const first = engine.get(id)
        if (!first.thread || first.status!=='passed')
          throw new Conflict('请在原对话中约定回访')
        return json(concerns.revisit(first.id,first.spec.title,days))
      }
      case '/api/concerns/add':
        return json(concerns.add(input))
      case '/api/concerns/act':
        concerns.act(input)
        return json({ ok: true })
      case '/api/projects/revoke-read': {
        const {id}=z.strictObject({id:z.string().regex(/^[a-f0-9]{64}$/)}).parse(input)
        readGrants.delete(id)
        return json({ok:true})
      }
      case '/api/projects/enable': {
        const {enabled}=z.strictObject({enabled:z.boolean()}).parse(input)
        if(!enabled)readGrants.clear()
        if(enabled&&!discoverable()) throw new Conflict('请先开启长期记忆和主动跟进')
        engine.db.prepare(enabled?"DELETE FROM settings WHERE key='ignoreProjects'":"INSERT OR IGNORE INTO settings VALUES('ignoreProjects','1')").run()
        refreshProjects()
        return json({ok:true})
      }
      case '/api/projects/history': {
        const {id} = z.strictObject({id:z.string().regex(/^[0-9a-f]{64}$/)}).parse(input)
        const current = () => {
          const row = projects.rows.find(p => p.id === id && p.sources.includes('Codex'))
          if (!row || !discoveryOn() || engine.paused || !team.enabled('codex'))
            throw new Conflict('项目已不可用，请检查项目发现、记忆和 Codex 开关')
          return row.root
        }
        const root = current()
        const history = await readProjectHistory(root, AbortSignal.timeout(15000), join(agentHome,'.codex'))
        if (current() !== root) throw new Conflict('项目已变化，请重新选择')
        return json(history)
      }
      case '/api/projects/allow': {
        const {id,repeat}=z.strictObject({id:z.string().length(64),repeat:z.boolean()}).parse(input)
        const current=()=>{
          const row=projectActivity(engine.list()).rows.find(r=>r.id===id)
          if(!row||engine.paused||engine.stopped||!team.enabled('codex'))throw new Conflict('项目或运行状态已变化，请刷新')
          return row
        }
        const row=current()
        const info=await inspectAsync(row.root,realpathSync(home))
        if(info.identity!==id||info.root!==current().root)throw new Conflict('项目目录已变化，请重新识别')
        if(patrolHost.busy(info.root))throw new Conflict('项目或执行器正忙，稍后重试')
        return json(patrol.start({root:info.root,fingerprint:info.fingerprint,audit:true,
          history:row.sources.includes('Codex'),apply:true,repeat}))
      }
      case '/api/patrol/start':
        return json(patrol.start(input))
      case '/api/patrol/stop':
        patrol.stop(z.uuid().parse(input.id))
        return json({ ok: true })
      case '/api/project/pick': {
        if (process.platform !== 'darwin') throw new ProjectError('请直接粘贴本机项目路径')
        try {
          const { stdout } = await promisify(execFile)(
            '/usr/bin/osascript',
            ['-e', 'POSIX path of (choose folder with prompt "选择交给 OpenGod 的本地项目")'],
            { timeout: 120000 }
          )
          return json({ root: stdout.trim() })
        } catch {
          return json({ root: '' })
        }
      }
      case '/api/project/inspect': {
        const info = await inspectAsync(
          z.string().trim().min(1).max(4096).parse(input.root),
          realpathSync(home)
        )
        return json({ ...info, standards: engine.projectStandards(info.identity) })
      }
      case '/api/room':{
        const {id,title}=z.strictObject({id:z.uuid(),title:z.string().trim().min(1).max(48)}).parse(input)
        engine.db.prepare('INSERT INTO rooms VALUES(?,?)').run(id,title)
        return json({id})
      }
      case '/api/focus':{
        const {id,rev,action}=z.strictObject({id:z.uuid(),rev:z.number().int(),action:z.enum(['activate','pause','resume','stop'])}).parse(input)
        if(!engine.attention.control(id,rev,action))throw new Conflict('关注已变化或主动跟进已关闭')
        return json({ok:true})
      }
      case '/api/insights/dismiss':{
        engine.attention.dismiss(z.string().length(64).parse(input.id))
        return json({ok:true})
      }
      case '/api/dialogue/amend': {
        const {id,rev,extra,request}=z.strictObject({id:z.uuid(),rev:z.number().int(),extra:z.string().trim().min(1).max(12000),request:z.uuid()}).parse(input)
        return json({id:engine.amend(id,rev,extra,request).id})
      }
      case '/api/dialogue': {
        if(input?.room!==undefined&&!engine.db.prepare('SELECT 1 FROM rooms WHERE id=?').get(z.uuid().parse(input.room)))throw new Conflict('侧聊不存在')
        let inspection
        let readScope:'once'|'session'|'reuse'='once'
        if(input?.pickRead!==undefined){
          if(input.pickRead!==true||input.mode!=='inspect'||input.collaborate||input.inspectProject!==undefined||test||process.platform!=='darwin'||!team.enabled('codex'))
            throw new Conflict('本机目录选择需要 macOS 和已开启的 Codex')
          const {stdout}=await promisify(execFile)('/usr/bin/osascript',
            ['-e','POSIX path of (choose folder with prompt "仅本次允许 Codex 只读检查所选项目副本，相关源码可能发送给 Codex。取消则不读取。")'],
            {timeout:120000}).catch(()=>({stdout:''}))
          if(!stdout.trim())return json({cancelled:true})
          const {root,identity,digest,branch}=await inspectVersion(stdout.trim(),realpathSync(home))
          if(!team.enabled('codex'))throw new Conflict('Codex 已关闭')
          inspection={root,identity,digest,branch}
          delete input.pickRead
        }
        if(input?.inspectProject!==undefined){
          const id=z.string().regex(/^[a-f0-9]{64}$/).parse(input.inspectProject)
          readScope=z.enum(['once','session','reuse']).default('once').parse(input.readScope)
          delete input.readScope
          if(input.mode!=='inspect'||input.collaborate)throw new Conflict('源码检查仅限 Codex 只读排查')
          const current=()=>discoveryOn()&&team.enabled('codex')&&projects.rows.find(r=>r.id===id)?.root
          const root=current()
          if(!root)throw new Conflict('未找到可检查的项目')
          const {identity,digest,branch}=await inspectVersion(root,realpathSync(home))
          if(identity!==id||current()!==root)throw new Conflict('项目已变化')
          if(readScope==='reuse'){
            const grant=readGrants.get(id)
            if(!grant||grant.until<=Date.now()||grant.digest!==digest||grant.branch!==branch){
              readGrants.delete(id)
              throw new Conflict('授权已过期或项目版本已变化，请重新发送并核对本次读取范围')
            }
          }
          inspection={root,identity,digest,branch}
          delete input.inspectProject
        }
        const item = engine.dialogue.submit(engine, input, team.automatic,inspection)
        if (!item) throw new Conflict('页面设置已更改，请刷新后继续')
        if(item.thread?.flow)collect(engine,item)
        if(inspection&&readScope==='session'&&item.thread?.inspection?.digest===inspection.digest)
          readGrants.set(inspection.identity,{until:Date.now()+30*60000,digest:inspection.digest,branch:inspection.branch})
        return json({ id:item.id })
      }
      case '/api/memory/atlas':
        z.strictObject({}).parse(input)
        return json(atlas(engine.db,engine.dialogue.memory(true).preferences))
      case '/api/memory/preview':
      case '/api/memory/import': {
        const preview = path === '/api/memory/preview'
        if (preview) z.strictObject({}).parse(input)
        if (!memoryEnabled()) throw new Conflict('长期记忆已停用')
        // Re-read on confirmation. Never trust a client-supplied line, path or list index.
        const rows = await readAgentMemory(agentHome)
        const choices = memoryChoices(engine.dialogue, team.automatic, rows)
        if (preview) return json(choices)
        engine.tx(() => saveChoices(engine.dialogue, choices, input))
        return json({ok:true})
      }
      case '/api/memory/forget-project':
        patrol.forgetProfile(z.uuid().parse(input.id))
        return json({ok:true})
      case '/api/memory': {
        const why = engine.tx(()=>engine.dialogue.change(input))
        if(!engine.attention.enabled())engine.attention.cancel()
        if(!discoveryOn())readGrants.clear()
        if(why) throw new Conflict(why)
        if(input.action==='use') await detectMemoryAgents()
        refreshProjects()
        return json({ok:true})
      }
      case '/api/create': {
        const { request, spec, project, collaborate } = z
          .strictObject({
            request: z.uuid(), spec: z.unknown(), project: selection.optional(), collaborate: z.boolean().optional()
          })
          .parse(input)
        const source = project ? '本地项目' : collaborate && team.automatic ? '手动协作' : '手动交代'
        const item = project ? await engine.createProject(spec,'ui:'+request,project) : engine.create(spec,'ui:'+request,source)
        return json({ id: item.id })
      }
      case '/api/sample':
        return json(scan(engine, samples, '流程样例'))
      case '/api/answer': {
        const { id, decision, index } = z
          .strictObject({ id: z.uuid(), decision: z.uuid(), index: z.number().int().min(0).max(3) })
          .parse(input)
        return json({ id: engine.answer(id, decision, index).id })
      }
      case '/api/action': {
        const { id, rev, action } = z
          .strictObject({
            id: z.uuid(),
            rev: z.number().int(),
            action: z.enum(['stop', 'pause', 'resume', 'retry'])
          })
          .parse(input)
        return json({ id: engine.action(id, rev, action).id })
      }
      case '/api/pause':
        wx.cancel()
        chatAuth.close()
        desktop.close()
        chats.close()
        engine.setPaused(z.boolean().parse(input.paused))
        if(engine.paused)engine.attention.cancel()
        return json({ ok: true })
      default:
        return json({ error: '未知操作' }, 404)
    }
  } catch (err) {
    if (err instanceof Conflict || err instanceof ProjectError) return json({ error: err.message }, 409)
    if (err instanceof z.ZodError || err instanceof SyntaxError)
      return json({ error: '请检查内容、长度及验收条件' }, 400)
    json({ error: '处理失败，请查看本地服务' }, 500)
  }
})
api.listen(port, '127.0.0.1', () => {
  console.log('OpenGod ' + origin + ' · ' + info.version)
  if (process.platform === 'win32' && process.argv.includes('--desktop') && !test) {
    execFile(
      join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'),
      [origin + '/'],
      { windowsHide: true },
      () => {}
    )
  }
  setInterval(() => {
    if (!engine.paused && !engine.stopped) {
      if (team.enabled('codex') || (team.automatic && (team.enabled('gemini') || team.enabled('devin'))))
        {
          engine.dialogue.mind.watch(engine, team.automatic)
          engine.attention.tick()
        }
      concerns.prepare(Date.now(), (item) => {
        const task = {
          promise: '为兑现这项承诺准备一个最小行动清单和一条可编辑的简短消息。',
          follow: '为等待回复的事情写一条自然的跟进消息，再给出未获回复时的备选做法。',
          routine: '做一份今天能执行的十分钟小计划，说明完成标志。'
        }[item.kind]
        return engine.create(
          {
            title: '牵挂草稿 · ' + item.title.slice(0, 60),
            goal: task + '仅准备文字，不代办或发送。事情是：' + item.title,
            criteria: ['不臆测已有回应或执行结果，未知细节留待确认。']
          },
          'concern:' + item.id,
          '我的牵挂'
        ).id
      })
    }
    concerns.tick(Date.now(), () => {
      if (!test && process.platform === 'darwin')
        execFile(
          '/usr/bin/osascript',
          ['-e', 'display notification "有牵挂到时间了，打开看看吧。" with title "OpenGod"'],
          { timeout: 5000 },
          () => {}
        )
    })
  }, 10000)
  setInterval(() => {
    poll()
    engine.tick()
    patrol.tick()
    initiative.tick()
    chats.tick()
    desktop.tick()
    sense.tick()
  }, 500)
})
function shutdown() {
  engine.stopped = true
  for(const ctrl of engine.active.values())ctrl.abort()
  mobile?.close()
  wx.cancel()
  chatAuth.close()
  desktop.close()
  chats.close()
  initiative.close()
  projects.clear()
  patrol.close()
  api.close()
  lock.close()
  engine.db.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
