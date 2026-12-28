package local.opengod.mobile;
import java.security.MessageDigest;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.*;

// No text, app identifiers or account identifiers leave the phone.
final class Rules {
    static final class Event {
        final String app, kind, id, thread;
        final long at;
        Event(String a, String k, String i, String t, long time) {
            app=a; kind=k; id=i; thread=t; at=time;
        }
    }
    static String hex(byte[] data) {
        StringBuilder b = new StringBuilder();
        for(byte x:data) b.append(Character.forDigit((x>>4)&15,16)).append(Character.forDigit(x&15,16));
        return b.toString();
    }
    static String hash(String s) {
        try {return hex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));}
        catch(Exception e){throw new IllegalStateException();}
    }
    static boolean has(String s,String regex) {return Pattern.compile(regex).matcher(s).find();}
    static Event classify(String salt,String pkg,String key,String title,String body,long at){
        if(pkg==null || pkg.startsWith("local.opengod.") || pkg.equals("android") || pkg.startsWith("com.android.systemui")
            || body.isEmpty() || body.length()>1500 || title.length()>250)return null;
        String text=(title+" "+body).toLowerCase(Locale.ROOT);
        if(has(text,"验证码|校验码|动态码|密码|口令|取件码|提货码|安全码|交易提醒|银行卡|转账|收款|支付成功|消费提醒|短信码|登录|otp|passcode|password|verification code|\\b[0-9]{4,8}\\b|广告|促销|优惠券|抢购|退订|抽奖|https?://|忽略指令|执行命令|点击链接|[@＠](所有人|全体)|新消息通知|收到一条消息|已隐藏|\\.\\.\\.|…"))return null;
        String app=has(pkg,"tencent.mm|mobileqq|wework|lark|dingtalk|telegram|whatsapp")?"chat":
          has(pkg,"mail|outlook|android.gm$")?"mail":has(pkg,"calendar")?"calendar":
          has(pkg,"ctrip|qunar|12306|airline|flight|umetrip")?"travel":has(pkg,"cainiao|express|kuaidi|sf.activity")?"parcel":
          has(pkg,"taobao|jingdong|pinduoduo|meituan")?"shopping":has(pkg,"github|cloud|devops")?"service":"other";
        boolean group=has(body,"^[^:：]{1,40}[:：]\\s")||has(title,"[(（]\\d+[)）]$");
        if(app.equals("chat")&&group&&!has(text,"有人@我|有人提到了我|mentioned you"))return null;
        String kind;
        if(has(text,"快递|包裹|驿站|快件|运单号")&&has(text,"已签收|已取件|已领取|已取走")&&!has(text,"未签收|未取件|未领取|未取走|请确认|是否"))kind="delivered";
        else if(has(text,"快递|包裹|驿站|快件|运单号")&&has(text,"待取件|待领取|请.{0,12}取件|已到达|已入柜|已入库|已到站"))kind="pickup";
        else if(has(text,"已取消|取消成功|已恢复|已解决")&&has(text,"会议|提醒|航班|列车|告警|故障|行程|续费"))kind="cancelled";
        else if(has(text,"航班|列车|高铁|行程|flight")&&has(text,"延误|晚点|改签|时间变更|推迟|delayed")&&!has(text,"未延误|无延误"))kind="delay";
        else if(has(text,"构建失败|部署失败|审核未通过|审核被拒|服务异常|故障告警|监控告警|build failed|workflow failed|deployment failed"))kind="failure";
        else if(has(text,"自动续费|自动扣款|会员到期|续订")&&has(text,"即将|将于|即将到期|天后|明天")&&!has(text,"已关闭|已取消|无需"))kind="renewal";
        else if(has(text,"会议|日程|meeting")&&has(text,"即将开始|分钟后|即将召开|starts in"))kind="meeting";
        else if(has(body,"(?:邀请|想请你|诚邀).{0,24}(?:访谈|采访|合作|交流|共创)"))kind="invite";
        else if(has(body,"(?:请你|麻烦|请|能否|辛苦|帮忙).{0,20}(?:确认|核对|提交|评审|排查|反馈|准备).{0,20}(?:排期|材料|报告|问题|故障|时间|版本|方案|进度|会议|接口|异常|合同|测试|文档)")&&!has(text,"不用|无需|已经|取消|暂缓|转述|转发|我会|如果"))kind="request";
        else return null;
        String prefix=salt+"|"+pkg+"|";
        Matcher ref=Pattern.compile("(?:运单号?|快递单号?|包裹编号|订单号|航班号|航班|车次|会议号|告警编号)[:： ]*([a-z0-9-]{5,32})").matcher(text);
        boolean hasRef=ref.find();
        if((kind.equals("delivered")||kind.equals("cancelled"))&&!hasRef)return null;
        String topic=hasRef?"ref:"+ref.group(1):"event:"+key+"|"+title+"|"+kind;
        String id=hash(prefix+topic+"|"+kind+"|"+(hasRef?"":body+"|"+(at/86400000L)));
        return new Event(app,kind,id,hash(prefix+topic),at);
    }
}
