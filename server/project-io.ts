// Keep large dependency trees off the HTTP and scheduler thread.
// Only the host constructs these jobs. No project modules run in this worker.
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { copyDeps, startProject, inspectProject, clone, projectDigest } from './project-files.ts'
import { ProjectError, type Project, type ProjectInfo, type Selection } from './project-types.ts'

type Job =
  | { op: 'inspect'; source: string; store: string; digest?: boolean }
  | { op: 'digest'; source:string }
  | { op: 'clone'; source: string; target: string }
  | { op: 'copy'; source: string; target: string }
  | { op: 'snapshot'; store: string; id: string; config: Selection }
  | { op: 'remove'; path: string }

function perform(job: Job) {
  switch (job.op) {
    case 'inspect': {
      const info = inspectProject(job.source, job.store)
      return job.digest ? { ...info, digest: projectDigest(info.root) } : info
    }
    case 'digest':return {digest:projectDigest(job.source)}
    case 'clone':
      return clone(job.source, job.target)
    case 'snapshot':
      return startProject(job.store, job.id, job.config)
    case 'copy':
      return copyDeps(job.source, job.target)
    case 'remove':
      return rmSync(job.path, { recursive: true, force: true })
  }
}

if (!isMainThread && workerData?.module === import.meta.url) {
  try {
    parentPort!.postMessage(perform(workerData.job))
  } catch (err) {
    if (err instanceof ProjectError) parentPort!.postMessage({ projectError: err.message })
    else throw err
  }
}

export function snapshotDigest(source:string){return run({op:'digest',source}) as Promise<{digest:string}>}
function run(job: Job) {
  return new Promise<void | Project | ProjectInfo | {digest:string}>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { module: import.meta.url, job },
      execArgv: []
    })
    let received = false
    worker.once('message', (value) => {
      received = true
      if (value?.projectError) reject(new ProjectError(value.projectError))
      else resolve(value)
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (!received) reject(Error('文件操作意外中断 ' + code))
    })
  })
}

export function preparePatrol(store: string, id: string, config: Selection) {
  return run({ op: 'snapshot', store, id, config }) as Promise<Project>
}
export async function prepareDeps(source: string, target: string) {
  if (existsSync(join(source, 'node_modules'))) await run({ op: 'copy', source, target })
}
export async function removeTree(path: string) {
  if (!existsSync(path)) return
  if (!existsSync(join(path, 'node_modules')) && !existsSync(join(path, 'src', 'node_modules')))
    return rmSync(path, { recursive: true, force: true })
  await run({ op: 'remove', path })
}

export function inspectAsync(source: string, store: string) {
  return run({ op: 'inspect', source, store }) as Promise<ProjectInfo>
}
export function cloneAsync(source: string, target: string) {
  return run({ op: 'clone', source, target }) as Promise<void>
}

export function inspectVersion(source: string, store: string) {
  return run({ op: 'inspect', source, store, digest: true }) as Promise<ProjectInfo & { digest: string }>
}
