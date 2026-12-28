package local.opengod.mobile;
import android.app.Activity;
import android.content.Intent;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
import com.google.zxing.*;
import com.google.zxing.qrcode.QRCodeReader;
import com.google.zxing.common.HybridBinarizer;

public final class Scan extends Activity implements SurfaceHolder.Callback, Camera.PreviewCallback {
    private Camera camera;
    public void onCreate(Bundle b){
        super.onCreate(b);
        SurfaceView view=new SurfaceView(this);setContentView(view);view.getHolder().addCallback(this);
        TextView text=new TextView(this);text.setText("将 Mac 上的配对码放在画面中央");text.setTextColor(0xffffffff);
        text.setBackgroundColor(0x99000000);text.setTextSize(17);text.setGravity(Gravity.CENTER);
        addContentView(text,new FrameLayout.LayoutParams(-1,160,Gravity.CENTER_HORIZONTAL|Gravity.BOTTOM));
    }
    public void surfaceCreated(SurfaceHolder holder){
        try{
            camera=Camera.open();
            Camera.Parameters p=camera.getParameters();
            if(p.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                p.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            camera.setParameters(p);camera.setDisplayOrientation(90);camera.setPreviewDisplay(holder);
            camera.startPreview();camera.setOneShotPreviewCallback(this);
        }catch(Exception e){Toast.makeText(this,"无法打开相机",Toast.LENGTH_SHORT).show();finish();}
    }
    public void onPreviewFrame(byte[] data,Camera c){
        if(camera!=c||isFinishing())return;
        try{
            Camera.Size s=c.getParameters().getPreviewSize();
            PlanarYUVLuminanceSource source=new PlanarYUVLuminanceSource(data,s.width,s.height,0,0,s.width,s.height,false);
            String code=new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
            if(code.startsWith("OG1|")&&code.length()<220){setResult(RESULT_OK,new Intent().putExtra("qr",code));finish();return;}
        }catch(Exception ignored){}
        getWindow().getDecorView().postDelayed(()->{if(camera==c&&!isFinishing())c.setOneShotPreviewCallback(this);},180);
    }
    public void surfaceChanged(SurfaceHolder h,int f,int w,int height){}
    public void surfaceDestroyed(SurfaceHolder h){release();}
    private void release(){if(camera!=null){camera.release();camera=null;}}
    public void onPause(){release();super.onPause();}
}
