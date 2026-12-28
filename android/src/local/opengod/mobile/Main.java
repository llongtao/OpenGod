package local.opengod.mobile;

import android.app.*;
import android.content.*;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.widget.*;
import android.graphics.*;
import android.Manifest;

public final class Main extends Activity {
    private LinearLayout box;
    private TextView status;
    private SharedPreferences p;
    private boolean pairing;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private final Runnable update=new Runnable(){public void run(){refresh();handler.postDelayed(this,1800);}};
    int dp(int d){return Math.round(d*getResources().getDisplayMetrics().density);}
    TextView text(String t,int size,boolean bold){
        TextView v=new TextView(this);v.setText(t);v.setTextSize(size);v.setTextColor(bold?0xff201e3e:0xff504f6e);
        v.setLineSpacing(dp(4),1);v.setPadding(0,dp(8),0,dp(10));if(bold)v.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(v);return v;
    }
    void button(String s,View.OnClickListener listener){
        Button v=new Button(this);v.setText(s);v.setAllCaps(false);v.setTextColor(Color.WHITE);
        v.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff5146df));
        v.setMinHeight(dp(56));v.setOnClickListener(listener);
        box.addView(v,new LinearLayout.LayoutParams(-1,-2));
    }
    public void onCreate(Bundle b){super.onCreate(b);p=Bridge.prefs(this);}
    public void onResume(){super.onResume();render();handler.post(update);if(Bridge.enabled(this))Bridge.worker.execute(()->Bridge.flush(getApplicationContext()));}
    public void onPause(){handler.removeCallbacks(update);super.onPause();}
    void refresh(){
        boolean granted=Bridge.granted(this);
        status.setText((p.contains("token")?"已配对  ·  "+p.getString("ip",""):"未配对")+
        "  ·  "+(!granted?"通知访问未开启":!p.getBoolean("active",false)?"已暂停":Listener.connected?"感知中":"等待系统连接")+
        "\n本机检查 "+p.getInt("observed",0)+" 条 · Mac 已接收 "+p.getInt("accepted",0)+" 条有效事件\n"+(pairing?"正在验证 Mac…":p.getString("state","")));
    }
    void render(){
        ScrollView scroll=new ScrollView(this);
        scroll.setBackgroundColor(0xfff7f7fd);
        box=new LinearLayout(this);box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24),dp(54),dp(24),dp(50));scroll.addView(box);setContentView(scroll);
        text("OpenGod",32,true);text("安卓通知感知",21,true);
        status=text("",15,false);refresh();
        if(!p.contains("token")){
            text("手机与 Mac 连接同一 Wi-Fi。在电脑的 OpenGod 打开「安卓通知」，点「生成配对码」。",16,false);
            button("扫描 Mac 配对码",v->{
                if(pairing)return;
                if(checkSelfPermission(Manifest.permission.CAMERA)!=0)requestPermissions(new String[]{Manifest.permission.CAMERA},1);
                else scan();
            });
            text("相机仅用于识别配对码。请只扫描自己电脑上的二维码，配对后再授权通知使用权。",14,false);
            return;
        }
        text("系统授权允许读取其他应用通知。本机筛选后，仅发送事件与应用类别、时间、匿名标识。原文和联系人不外发。Mac 可交给 Codex 准备草稿，不自动操作账号。",15,false);
        if(!Bridge.granted(this)){
            button("打开通知使用权设置",v->{try{startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));}
              catch(Exception e){startActivity(new Intent(Settings.ACTION_SETTINGS));}});
        }else{
            button(p.getBoolean("active",false)?"暂停感知并清空待发队列":"开启所选类别的感知",v->{
                if(p.getBoolean("active",false))Bridge.stop(this,false);
                else p.edit().putBoolean("active",true).apply();
                render();
            });
        }
        button("检查 Mac 连接",v->Bridge.worker.execute(()->{
            try{Bridge.send(p,"test","{}");Bridge.status(this,"Mac 连接正常 · 未创建测试事项");}
            catch(Exception e){Bridge.status(this,"未连接，请检查网络、配对和 Mac 主动发现开关");}
        }));
        text("感知范围",18,true);
        String[] keys={"chat","mail","travel","parcel","calendar","shopping","service","other"};
        String[] names={"聊天","邮件","出行","快递","日历","购物","开发与云服务","其他应用"};
        for(int i=0;i<keys.length;i++){
            final String k=keys[i];CheckBox v=new CheckBox(this);v.setText(names[i]);v.setTextSize(16);
            v.setChecked(p.getBoolean(k,true));v.setOnCheckedChangeListener((cb,on)->p.edit().putBoolean(k,on).apply());box.addView(v);
        }
        text("应用按包名归类，未识别的归入「其他应用」。离线最多暂存 64 条脱敏事件，超过 24 小时不再投递。",14,false);
        button("解除手机配对",v->{Bridge.stop(this,true);render();});
        text("解除后请在 Mac 端同步断开。系统通知使用权可随时在设置中撤销。",14,false);
    }
    void scan(){startActivityForResult(new Intent(this,Scan.class),2);}
    public void onRequestPermissionsResult(int r,String[] permissions,int[] results){
        super.onRequestPermissionsResult(r,permissions,results);
        if(r==1&&results.length>0&&results[0]==0)scan();
    }
    protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request!=2||result!=RESULT_OK||data==null)return;
        String code=data.getStringExtra("qr");pairing=true;
        Bridge.worker.execute(()->{
            try{Bridge.pair(this,code);}catch(Exception e){Bridge.status(this,"未配对。请检查同一 Wi-Fi、二维码有效期和本地网络权限。");}
            runOnUiThread(()->{pairing=false;if(!isDestroyed())render();});
        });
    }
}
