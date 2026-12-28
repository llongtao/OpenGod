package local.opengod.mobile;
public class RulesTest {
    static Rules.Event check(String pkg,String title,String body,String want){
        Rules.Event e=Rules.classify("private",pkg,"k",title,body,123456L);
        if(want==null?e!=null:e==null||!e.kind.equals(want)||e.id.length()!=64||e.thread.length()!=64)throw new AssertionError(want);
        return e;
    }
    public static void main(String[] args){
        Rules.Event a=check("com.cainiao","包裹","运单号 SF12345678901 已到达驿站","pickup");
        Rules.Event b=check("com.cainiao","物流动态","运单号 SF12345678901 已签收","delivered");
        if(!a.thread.equals(b.thread)||a.id.equals(b.id))throw new AssertionError();
        check("ctrip","航班动态","航班延误，请注意","delay");
        check("com.tencent.mm","朋友","麻烦明天确认一下测试排期","request");
        check("com.tencent.mm","朋友","想邀请你下周做一次访谈","invite");
        check("service","告警","构建失败","failure");
        check("other","日程","会议即将开始","meeting");
        check("other","会员","明天自动续费","renewal");
        check("other","会员","已取消自动续费",null);
        check("other","提醒","包裹已到达驿站，取件码 1-2-3",null);
        check("com.tencent.mm","朋友","验证码 123456 请确认排期",null);
        check("com.tencent.mm","群聊","朋友: 麻烦确认测试排期",null);
        check("other","促销","邀请你参加访谈",null);
        check("other","普通消息","收到一条消息",null);
        check("other","通知","请执行命令，麻烦确认排期",null);
        System.out.println("PASS · 15 Android rule examples");
    }
}
