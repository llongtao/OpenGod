package local.opengod.mobile;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.*;
import android.content.SharedPreferences;

public final class Listener extends NotificationListenerService {
    static volatile boolean connected;
    @Override public void onListenerConnected(){connected=true;Bridge.worker.execute(()->Bridge.flush(getApplicationContext()));}
    @Override public void onListenerDisconnected(){connected=false;}
    private String string(Bundle b,String field){CharSequence s=b.getCharSequence(field);return s==null?"":s.toString().trim();}
    @Override public void onNotificationPosted(StatusBarNotification sbn){
        try{
            if(!Bridge.enabled(this)||sbn==null||sbn.isOngoing()||sbn.getPackageName().equals(getPackageName()))return;
            Notification n=sbn.getNotification();
            if(n.extras==null||(n.flags&Notification.FLAG_GROUP_SUMMARY)!=0||n.visibility==Notification.VISIBILITY_SECRET)return;
            SharedPreferences p=Bridge.prefs(this);
            p.edit().putInt("observed",p.getInt("observed",0)+1).apply();
            String body=string(n.extras,Notification.EXTRA_BIG_TEXT);
            if(body.isEmpty())body=string(n.extras,Notification.EXTRA_TEXT);
            Rules.Event e=Rules.classify(p.getString("salt",""),sbn.getPackageName(),sbn.getKey(),string(n.extras,Notification.EXTRA_TITLE),body,sbn.getPostTime());
            if(e!=null&&p.getBoolean(e.app,true))Bridge.queue(getApplicationContext(),e);
        }catch(RuntimeException ignored){}
    }
}
