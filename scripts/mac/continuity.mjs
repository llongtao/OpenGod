// Pure upgrade preflight policy. Extracted requirements are only ever passed as one execFile argument.
export function requirement(output) {
  let expression
  for (const line of output.split(/\r?\n/)) {
    if (/[\p{Cc}\u2028\u2029]/u.test(line)) {
      throw new Error('Invalid control character in codesign output')
    }
    const match = /^ *(?:# +)?designated +=>(.*)$/.exec(line)
    if (!match) continue
    if (expression !== undefined) throw new Error('Multiple designated requirements')
    expression = match[1].trim()
  }
  if (!expression) throw new Error('Missing or empty designated requirement')
  return expression
}
export function signingPlan(env) {
  const upgrade = Object.hasOwn(env, 'OPENGOD_MAC_PREVIOUS_APP')
  if (!Object.hasOwn(env, 'OPENGOD_MAC_SIGN_IDENTITY')) {
    if (upgrade) throw new Error('Upgrade requires OPENGOD_MAC_SIGN_IDENTITY')
    return { identity: '-', upgrade: false }
  }

  const identity = env.OPENGOD_MAC_SIGN_IDENTITY
  if (typeof identity !== 'string' || !/^[0-9a-fA-F]{40}$/.test(identity)) {
    throw new Error('OPENGOD_MAC_SIGN_IDENTITY must be a 40-digit hexadecimal fingerprint')
  }

  if (upgrade) {
    const path = env.OPENGOD_MAC_PREVIOUS_APP
    if (
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      !path.endsWith('.app') ||
      path.split('/').includes('..') ||
      /\p{Cc}/u.test(path)
    ) {
      throw new Error('Invalid OPENGOD_MAC_PREVIOUS_APP path')
    }
  }
  return { identity: identity.toUpperCase(), upgrade }
}
