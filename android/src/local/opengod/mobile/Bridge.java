package local.opengod.mobile;

import android.app.job.*;
import android.content.*;
import android.app.NotificationManager;
import java.io.*;
import org.json.*;
import java.util.*;
import java.util.concurrent.*;

final class Bridge {
    static final ExecutorService worker = Executors.newSingleThreadExecutor();
    static final int JOB=17018;
    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("local",Context.MODE_PRIVATE); }
    static boolean granted(Context c) {
        if(android.os.Build.VERSION.SDK_INT<27)return Listener.connected;
        return c.getSystemService(NotificationManager.class).isNotificationListenerAccessGranted(new ComponentName(c,Listener.class));
    }
    static boolean enabled(Context c){
        SharedPreferences p=prefs(c);
        return p.contains("token") && p.getBoolean("active",false) && granted(c);
    }
    static void pair(Context c,String code) throws Exception{
        String[] a=code.split("\\|",-1);
        if(a.length!=5||!a[0].equals("OG1")||!a[2].equals("5387"))throw new IOException();
        String token=new JSONObject(Transport.call(a[1],a[3],a[4],"pair","{}")).getString("token");
        if(!token.matches("[0-9a-f]{64}"))throw new IOException();
        prefs(c).edit().clear().putString("ip",a[1]).putString("pin",a[3]).putString("token",token).putString("salt",UUID.randomUUID().toString()).commit();
    }
    static String send(SharedPreferences p,String path,String payload)throws Exception{
        return Transport.call(p.getString("ip",""),p.getString("pin",""),p.getString("token",""),path,payload);
    }
    static void status(Context c,String text){prefs(c).edit().putString("state",text).apply();}
    static synchronized void stop(Context c,boolean forget){
        SharedPreferences.Editor e=prefs(c).edit();
        if(forget)e.clear();else e.putBoolean("active",false).remove("queue").remove("state");
        e.commit();
        c.getSystemService(JobScheduler.class).cancel(JOB);
    }
    static synchronized void queue(Context c,Rules.Event e){
        if(!enabled(c))return;
        SharedPreferences p=prefs(c);
        try{
            JSONArray arr=new JSONArray(p.getString("queue","[]"));
            for(int i=0;i<arr.length();i++)if(arr.getJSONObject(i).getString("id").equals(e.id))return;
            while(arr.length()>=64)arr.remove(0);
            arr.put(new JSONObject().put("id",e.id).put("thread",e.thread).put("at",e.at).put("app",e.app).put("kind",e.kind));
            p.edit().putString("queue",arr.toString()).apply();
            worker.execute(()->flush(c));
            schedule(c);
        }catch(Exception ignored){status(c,"待重试");}
    }
    static void schedule(Context c){
        JobScheduler jobs=c.getSystemService(JobScheduler.class);
        if(jobs.getPendingJob(JOB)==null)jobs.schedule(new JobInfo.Builder(JOB,new ComponentName(c,Retry.class))
            .setMinimumLatency(30000).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(60000,JobInfo.BACKOFF_POLICY_EXPONENTIAL).build());
    }
    static synchronized void removeFirst(SharedPreferences p,String id)throws Exception{
        JSONArray q=new JSONArray(p.getString("queue","[]"));
        if(q.length()>0&&id.equals(q.getJSONObject(0).getString("id"))){
            q.remove(0);p.edit().putString("queue",q.toString()).apply();
        }
    }
    static boolean flush(Context c){
        SharedPreferences p=prefs(c);
        try{
            while(enabled(c)){
                JSONArray arr=new JSONArray(p.getString("queue","[]"));
                if(arr.length()==0)return true;
                JSONObject f=arr.getJSONObject(0);
                if(System.currentTimeMillis()-f.getLong("at")<86400000L&&p.getBoolean(f.getString("app"),true)){
                    JSONObject reply=new JSONObject(send(p,"event",f.toString()));
                    if(reply.getBoolean("added")) p.edit().putInt("accepted",p.getInt("accepted",0)+1).apply();
                    status(c,"Mac 已收到 · "+new java.text.SimpleDateFormat("HH:mm",Locale.CHINA).format(new Date()));
                }
                removeFirst(p,f.getString("id"));
            }
        }catch(SecurityException e){stop(c,true);status(c,"Mac 已断开，请重新配对");}
         catch(Exception e){status(c,"待重试 · 请检查同一 Wi-Fi、电脑时间和主动发现开关");return false;}
        return true;
    }
}
