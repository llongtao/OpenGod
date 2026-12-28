import { setTimeout as sleep } from 'node:timers/promises'
import type { Agent } from '../server/codex.ts'
import { rubric, type Item } from '../server/domain.ts'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { projectRubric } from '../server/project-run.ts'

export class Fake implements Agent {
  async run(i: Item, signal: AbortSignal, started: (pid: number) => void) {
    started(process.pid)
    await sleep(30, null, { signal })
    if(i.segments)return {groups:[i.segments.map((_,n)=>n)]}
    if(i.order)return {deliver:false,done:false,content:'',why:'',key:'',links:[],insights:[],afterMinutes:0,nextMinutes:60}
    if (i.thread?.mode==='talk') {
      if(i.following&&process.env.OPENGOD_TEST_FOLLOW_FIXTURE){
        const fixture=JSON.parse(process.env.OPENGOD_TEST_FOLLOW_FIXTURE)
        if(fixture.quote===i.spec.goal)return {next:'answer',tracking:[fixture],content:'模拟回复',changes:[],proposals:[]}
      }
      if (i.context?.understand?.imported) {
        const { facts, imported } = i.context.understand
        return { changes: [], proposals: [], content: '模拟上下文 · ' + facts[Object.keys(imported)[0]] }
      }
      if(i.spec.goal==='我想每周留半天陪女儿，可总被工作打断。')
        return {changes:[{action:'add',target:'',text:'想每周留半天陪女儿',quote:'每周留半天陪女儿'}],proposals:[],content:'你想给她一段不用等你回完消息的时间。先从这周开始，选一个你最容易守住的半天。你们平常喜欢一起做什么？'}
      if(i.spec.goal==='她喜欢骑车。' && i.context?.previous.at(-1)?.question.includes('女儿'))
        return {changes:[],proposals:[],content:'那就从一次短途骑行开始。让她挑路线，你负责留出时间。先约好一小时，路上把工作消息静音，回家再一起选一张最喜欢的照片。'}
      return {changes:[],proposals:[],content:'模拟回复 '+i.spec.goal}
    }
    if (i.project) {
      const work = join(process.env.OPENGOD_HOME!, 'runs', i.attempt!, 'work')
      const fixture = join(work, 'browser-fixture.cjs')
      if (!['module.exports=1', 'module.exports=2'].includes(readFileSync(fixture, 'utf8')))
        throw Error('仅支持浏览器测试样例')
      if (i.stage === 'plan')
        return { steps: ['修改样例常量'], question: '', options: [], recommended: 0, reason: '' }
      if (i.stage === 'review')
        return { checks: projectRubric(i).map(() => ({ ok: true, evidence: '样例常量已更新' })) }
      if (!i.project.history.length)
        return {
          summary: '',
          question: '返回什么？',
          options: [
            { label: '两倍', impact: '改为 2' },
            { label: '三倍', impact: '改为 3' }
          ],
          recommended: 0,
          reason: '满足原有测试'
        }
      writeFileSync(fixture, 'module.exports=2')
      return { summary: '常量改为 2', question: '', options: [], recommended: 0, reason: '' }
    }
    if (i.stage === 'plan')
      return {
        steps: ['分析输入和边界情况', '生成候选成果', '检查交付物'],
        question: i.spec.choice?.question ?? '',
        options: i.spec.choice?.options ?? [],
        recommended: 0,
        reason: '验证预设规则'
      }
    if (i.stage === 'review')
      return { checks: rubric(i).map(() => ({ ok: true, evidence: '模拟评审依据' })) }
    if (!i.spec.source) return { content: '模拟成果 ' + i.spec.goal }
    if (!i.results.length) return { content: i.spec.source }
    if (!i.spec.choice)
      return {
        content:
          'function exportRows(rows){return rows.filter((r,j)=>rows.findIndex(x=>x.id===r.id)===j)}'
      }
    return {
      content:
        i.decision?.answer === 1
          ? 'function reportDays(r){return [r.start.slice(0,10)]}'
          : 'function reportDays(r){const arr=[];for(let n=Date.parse(r.start.slice(0,10));n<Date.parse(r.end);n+=86400000)arr.push(new Date(n).toISOString().slice(0,10));return arr}'
    }
  }
}
