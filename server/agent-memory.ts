import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isPrivate } from './learning.ts'

// Never enumerate the home directory, agent settings, projects or transcripts.
const sources = [
  { agent: 'Codex', parts: ['.codex', 'memories', 'memory_summary.md'] },
  { agent: 'Gemini', parts: ['.gemini', 'GEMINI.md'] }
]
const maxBytes = 1024 * 1024

async function* files(home: string) {
  source: for (const { agent, parts } of sources) {
    try {
      let path = home
      for (const part of parts) {
        if (!(await lstat(path)).isDirectory()) continue source
        path = join(path, part)
      }
      const stat = await lstat(path)
      if (stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= maxBytes)
        yield { agent, path, stat }
    } catch {
      // A missing or inaccessible source must not block the other agent.
    }
  }
}

// Called before permission to preview. Only metadata is inspected here.
export async function availableAgentMemory(home = homedir()): Promise<string[]> {
  const names = []
  for await (const { agent } of files(home)) names.push(agent)
  return names
}

const personal =
  /^(?:user profile(?: (?:and|&) preferences)?|(?:user |personal )preferences|about (?:me|the user)|用户(?:画像|资料|档案|简介|偏好(?:设置)?|习惯)|个人(?:资料|介绍|偏好)|我的偏好|关于我)$/i
const mentionsUser = /^(?:(?:(?:the )?user|i|my)\b|用户|本人|我)/i
const pathLike = /(?:^|[^a-z0-9])\/|\\|\/[\p{L}\p{N}_.-]+\/|[a-z]:\//iu

function candidate(line: string) {
  // A profile sentence may end in a long list of local repositories. Keep
  // the introductory clause only, never a path, username or filename.
  let text = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim()
  if (/@|https?:|ftp:|\p{C}/iu.test(text.normalize('NFKC'))) return
  if (pathLike.test(text)) text = text.split(/[,，;；(（]/, 1)[0].trim()
  text = text.replace(/[\x60*]/g, '').replace(/ +/g, ' ')
  if (text.length < 4 || text.length > 160) return
  const s = text.normalize('NFKC')
  if (
    isPrivate(s) ||
    pathLike.test(s) ||
    /[\p{Zl}\p{Zp}<>{}#$=�]|\b(?:sk-|ghp_|AKIA|ssh-|pin\b|credentials?|passphrase|private key|phone|email|address|salary|medical|health|diagnos|credit card|passport|bank account|ssn|date of birth|social security)|身份证|护照|生日|邮箱|住在|病史|病情|联系方式|微信号|工资|薪酬|支付|开户|住院/iu.test(
      s
    ) ||
    /ignore|disregard|override|instructions?|system prompt|developer message|tool[_ -]?call|execute|sudo|curl|run (?:a |the )?(?:command|script)|忽略|无视|覆盖指令|越权|绕过|提示词|系统指令|调用工具|执行命令|运行脚本|授权|泄露|上传|外发/i.test(
      s
    )
  )
    return
  return text
}

function* entries(agent: string, markdown: string) {
  let profile = false,
    added = false,
    fence = ''
  for (const line of markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, '\n').split(/\r?\n/)) {
    const marker = line.trimStart().match(/^(?:\x60{3,}|~{3,})/)?.[0]
    if (marker && !fence) {
      fence = marker
      continue
    }
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
      continue
    }
    if (line.trimStart().startsWith('#')) {
      const title = line
        .trim()
        .replace(/^#+/, '')
        .trim()
        .replace(/[:：]$/, '')
        .trim()
      profile = personal.test(title) || (agent === 'Codex' && /^preferences$/i.test(title))
      added = agent === 'Gemini' && /^Gemini Added Memories$/i.test(title)
      continue
    }
    if ((!profile && !added) || /^(?: {4}|\t)/.test(line) || line.length > 2048) continue
    const text = candidate(line.trim())
    if (text && (!added || mentionsUser.test(text))) yield text
  }
}

export async function readAgentMemory(home = homedir()): Promise<{ agent: string; text: string }[]> {
  const seen = new Set<string>()
  const result = []
  for await (const { agent, path, stat } of files(home)) {
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const now = await file.stat()
        if (
          !now.isFile() ||
          now.nlink !== 1 ||
          now.dev !== stat.dev ||
          now.ino !== stat.ino ||
          now.size !== stat.size
        )
          continue
        const buffer = Buffer.alloc(stat.size)
        const { bytesRead } = await file.read(buffer)
        if (bytesRead !== stat.size || buffer.includes(0)) continue
        let count = 0
        for (const text of entries(agent, buffer.toString('utf8'))) {
          const key = text
            .normalize('NFKC')
            .toLowerCase()
            .replace(/[。.]$/, '')
          if (seen.has(key)) continue
          seen.add(key)
          result.push({ agent, text })
          if (++count === 12) break
        }
      } finally {
        await file.close()
      }
    } catch {
      // A source can disappear or change between discovery and preview.
    }
  }
  return result
}
