package local.opengod.mobile;
import java.io.*;
import java.net.*;
import java.security.*;
import java.security.cert.*;
import javax.net.ssl.*;

final class Transport {
    static boolean address(String ip) {
        if(!ip.matches("(?:10\\.|192\\.168\\.|172\\.(?:1[6-9]|2[0-9]|3[01])\\.).*")||!ip.matches("(?:[0-9]{1,3}\\.){3}[0-9]{1,3}")) return false;
        for(String v:ip.split("\\."))if(Integer.parseInt(v)>255)return false;
        return true;
    }
    static String call(String ip, String pin, String token, String path, String body) throws Exception {
        if(!address(ip)||!pin.matches("[a-f0-9]{64}")||!token.matches("[a-f0-9]{64}")) throw new IOException();
        SSLContext ssl=SSLContext.getInstance("TLS");
        ssl.init(null,new TrustManager[]{new X509TrustManager(){
            public X509Certificate[] getAcceptedIssuers(){return new X509Certificate[0];}
            public void checkClientTrusted(X509Certificate[] c,String t) throws CertificateException{throw new CertificateException();}
            public void checkServerTrusted(X509Certificate[] c,String t) throws CertificateException{
                try{
                    if(c==null||c.length==0)throw new CertificateException();
                    c[0].checkValidity();
                    String digest=Rules.hex(MessageDigest.getInstance("SHA-256").digest(c[0].getEncoded()));
                    if(!pin.equals(digest))throw new CertificateException();
                }catch(Exception e){throw new CertificateException();}
            }
        }},null);
        HttpsURLConnection con=(HttpsURLConnection)new URL("https://"+ip+":5387/"+path).openConnection(Proxy.NO_PROXY);
        try{
            con.setSSLSocketFactory(ssl.getSocketFactory());
            con.setInstanceFollowRedirects(false);
            con.setConnectTimeout(5000);con.setReadTimeout(5000);
            con.setDoOutput(true);con.setRequestMethod("POST");
            con.setRequestProperty("Content-Type","application/json");
            con.setRequestProperty("Authorization","Bearer "+token);
            con.setRequestProperty("Connection","close");
            try(OutputStream out=con.getOutputStream()){out.write(body.getBytes("UTF-8"));}
            int status=con.getResponseCode();
            if(status==401)throw new SecurityException();
            if(status!=200)throw new IOException();
            try(BufferedReader in=new BufferedReader(new InputStreamReader(con.getInputStream(),"UTF-8"))){return in.readLine();}
        }finally{con.disconnect();}
    }
}
