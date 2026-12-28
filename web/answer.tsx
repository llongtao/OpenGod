import React from 'react'

// Only a small, safe Markdown subset. Never embed arbitrary HTML or remote media.
export function Answer({ text = '' }: { text?: string }) {
  return (
    <>
      {text
        .split(
          /(\[[^\]\n]{1,160}\]\(https?:\/\/[^\s()<>]{1,1600}\)|\*\*[^*\n]{1,300}\*\*|`[^`\n]{1,300}`)/g
        )
        .map((part, n) => {
          if (n % 2 === 0) return part
          if (part.startsWith('**')) return <strong key={n}>{part.slice(2, -2)}</strong>
          if (!part.startsWith('[')) return <code key={n}>{part.slice(1, -1)}</code>
          const split = part.indexOf('](')
          try {
            const url = new URL(part.slice(split + 2, -1))
            if (!url.username && !url.password && ['https:', 'http:'].includes(url.protocol))
              return (
                <a key={n} target="_blank" rel="noopener noreferrer" title={url.href} href={url.href}>
                  {part.slice(1, split)}
                </a>
              )
          } catch {}
          return part
        })}
    </>
  )
}
