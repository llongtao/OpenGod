import { parsePatch } from 'diff'

export function patchStats(text: string) {
  let files = 0
  let additions = 0
  let deletions = 0

  for (const file of parsePatch(text)) {
    // 新建空文件只有文件头，没有变更区块。
    if (file.hunks.length || file.oldFileName === '/dev/null') files++
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith('+')) additions++
        else if (line.startsWith('-')) deletions++
      }
    }
  }
  return { files, additions, deletions }
}
