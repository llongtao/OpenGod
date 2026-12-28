import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readChatLab } from '../server/chatlab.ts'
import { perceive } from '../server/chat-perception.ts'
const now = Date.parse('2030-03-06T02:00Z')
const members = [{ platformId: 'me' }, { platformId: 'friend' }]
const meta = { type: 'private', platform: 'wechat', ownerId: 'me' }
const msg = {
  platformMessageId: '42',
  type: 0,
  content: '我会明天提交方案',
  timestamp: now / 1000 - 1,
  sender: 'me'
}
test('ChatLab v10 SQL 与 JSONL 跨设备稳定去重，追加收件回执闭环，快照保持不变', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengod-chatlab-'))
  try {
    const f = join(dir, 'sample.db'),
      db = new DatabaseSync(f)
    db.exec(`CREATE TABLE meta(platform TEXT,owner_id TEXT,type TEXT,schema_version INTEGER,group_id TEXT);
 INSERT INTO meta VALUES('wechat','me','private',10,NULL);
 CREATE TABLE member(id INTEGER PRIMARY KEY,platform_id TEXT);
 INSERT INTO member VALUES(1,'me'),(2,'friend');
 CREATE TABLE message(id INTEGER PRIMARY KEY,sender_id INTEGER,ts INTEGER,type INTEGER,content TEXT,platform_message_id TEXT,reply_to_message_id TEXT);`)
    db.prepare('INSERT INTO message VALUES (1,1,?,0,?,?,NULL)').run(msg.timestamp, msg.content, '42')
    db.close()
    const before = readFileSync(f)
    const read = () => readChatLab(dir, now)
    assert.equal(perceive(read().messages, now)[0].kind, 'pledge')
    const records = [
      { _type: 'header', meta },
      ...members.map((m) => ({ _type: 'member', ...m })),
      { _type: 'message', ...msg }
    ]
    const dump = () =>
      writeFileSync(join(dir, 'export.jsonl'), records.map((r) => JSON.stringify(r)).join('\n'))
    dump()
    assert.equal(read().scanned, 1)
    records.push({
      _type: 'message',
      ...msg,
      sender: 'friend',
      platformMessageId: '43',
      timestamp: now / 1000,
      content: '我已经收到方案了'
    })
    dump()
    assert.equal(perceive(read().messages, now)[0].kind, 'closed')
    assert.deepEqual(readFileSync(f), before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('资料库忽略软链接，缺少本人身份时不猜，异常不泄漏正文', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengod-chatlab-'))
  try {
    const file = join(dir, 'private.json')
    writeFileSync(file, JSON.stringify({ meta: { ...meta, ownerId: null }, members, messages: [msg] }))
    assert.throws(() => readChatLab(dir, now), /ownerId|Error/)
    writeFileSync(file, JSON.stringify({ meta, members, messages: [msg] }))
    symlinkSync(file, join(dir, 'link.json'))
    assert.equal(readChatLab(dir, now).scanned, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
