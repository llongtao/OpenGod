// Privacy and explicit task routing only. Personal meaning is determined by the model.
export function isPrivate(s: string) {
  return /(?:密码|口令|验证码|账号|账户|密钥|令牌|私钥|身份证|信用卡|卡号|薪水|年薪|存款|病历|诊断|疾病|过敏|银行卡|住址|地址|手机号码?|电话号码?|薪资|收入|助记词|口令|token|secret|bearer|password|api[_ -]?key|https?:|@|\d{7,}|[a-z\d_-]{24,})/i.test(
    s
  )
}
export function background(s: string) {
  return (
    !/[?？]|不用|不需要|先别|不要|只聊|能不能|可不可以|别做|是否|怎么|假如|如果|例如|比如|引号|自己写|别帮我/.test(
      s
    ) &&
    (/^(?:请|麻烦你|现在|再|直接)*(?:帮我|替我|给我)(?:写|总结|整理|草拟|编写|准备|列出|生成|制作|改写|润色|起草|制订|制定|规划|做个|做份)/.test(
      s
    ) ||
      /^(?:麻烦你|请你|请|帮我|替我|给我|帮忙|直接|现在|再|就|按刚才的思路|继续|\s)*(?:写一(?:篇|份|封|段|个|首|本)|起草|拟一|整理一|生成一|制作一|准备一|做一(?:份|个|张)|开始推进|按(?:刚才|这个|上面).{0,15}(?:推进|执行|整理|写|做))/.test(
        s
      ))
  )
}
