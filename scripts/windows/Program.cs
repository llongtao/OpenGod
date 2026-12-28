using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Automation;
using System.IO;

// Read-only UI Automation. Neither the app nor the notification shade is opened.
internal static class Program
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr handle);
    private static readonly List<string> previews = new();
    private static readonly List<object> notices = new();
    private static bool foreground, minimized, desktop;
    private static string ax = "offline", nc = "offline";
    private static Condition Any(PropertyCondition[] alternatives) => new OrCondition(alternatives);
    private static Condition Ids(params string[] ids) =>
        Any(ids.Select(x => new PropertyCondition(AutomationElement.AutomationIdProperty, x)).ToArray());
    private static Condition Role(ControlType type) => new PropertyCondition(AutomationElement.ControlTypeProperty, type);
    private static void Sessions(AutomationElement window) {
        var filter = new AndCondition(Role(ControlType.List), new OrCondition(
            Ids("session_list","SessionList"),
            Any(new[]{"会话","會話","對話","Chats"}.Select(x=>new PropertyCondition(AutomationElement.NameProperty,x)).ToArray())));
        var list=window.FindFirst(TreeScope.Descendants,filter);
        if(list==null)return;
        ax="ok";
        var handle=(IntPtr)window.Current.NativeWindowHandle;
        foreground=GetForegroundWindow()==handle;
        minimized=IsIconic(handle);
        foreach(AutomationElement row in list.FindAll(TreeScope.Children,Role(ControlType.ListItem))){
            if(previews.Count>=120)break;
            var p=row.Current;
            if(p.ClassName!="mmui::ChatSessionCell" && !p.AutomationId.StartsWith("session_item_",StringComparison.Ordinal))continue;
            if(p.Name.Length is >0 and <=4200) previews.Add(p.Name);
        }
    }
    private static void Toasts(AutomationElement window) {
        nc="ok";
        var cards=window.FindAll(TreeScope.Descendants,new OrCondition(
            Ids("ToastView","ToastCenterView","ToastContent","ToastViewRoot","ToastNotification","NotificationView"),
            new PropertyCondition(AutomationElement.ClassNameProperty,"ToastView")));
        foreach(AutomationElement card in cards){
            if(notices.Count>=40)break;
            var header=card.FindFirst(TreeScope.Descendants,Ids("AppName","AppNameText","AttributionText","ToastAppName","AppNameTextBlock"));
            if(header==null)continue;
            var app=header.Current.Name;
            if(app.Length is 0 or >180 || (!desktop && app is not ("微信" or "Weixin" or "WeChat")))continue;
            var title=card.FindFirst(TreeScope.Descendants,Ids("Title","TitleText","TitleTextBlock","ToastTitle"));
            var message=card.FindFirst(TreeScope.Descendants,Ids("Body","Message","BodyText","BodyTextBlock","ToastBody","MessageText"));
            if(message==null || (!desktop && title==null))continue;
            var peer=title?.Current.Name ?? "";
            var body=message.Current.Name;
            if((desktop || peer.Length>0) && peer.Length<=500 && body.Length is >0 and <=4200){
                if(desktop)notices.Add(new{app,title=peer,body});
                else notices.Add(new{peer,body});
            }
        }
    }
    [MTAThread]
    static void Main(string[] args) {
        Console.OutputEncoding=new UTF8Encoding(false);
        desktop=args.Contains("--desktop");
        var winRoot=Environment.GetFolderPath(Environment.SpecialFolder.Windows)+Path.DirectorySeparatorChar;
        foreach(var name in new[]{"Weixin","WeChat","ShellExperienceHost","ShellHost","StartMenuExperienceHost"}){
            var isChat=name is "Weixin" or "WeChat";
            if(desktop&&isChat)continue;
            foreach(var process in Process.GetProcessesByName(name)){
                using(process)try{
                    if(!isChat && process.MainModule?.FileName.StartsWith(winRoot,StringComparison.OrdinalIgnoreCase)!=true) continue;
                    if(isChat && ax=="offline")ax="unavailable";
                    if(!isChat)nc="ok";
                    var windows=AutomationElement.RootElement.FindAll(TreeScope.Children,new PropertyCondition(AutomationElement.ProcessIdProperty,process.Id));
                    foreach(AutomationElement window in windows){
                        if(isChat) {
                            if(ax!="ok")Sessions(window);
                        } else Toasts(window);
                    }
                }catch(Exception){
                    if(isChat&&ax!="ok")ax="unavailable";
                    if(!isChat&&notices.Count==0)nc="unavailable";
                }
            }
        }
        object output= new{ax,nc,foreground,minimized,previewCount=previews.Count,noticeCount=notices.Count};
        if(Console.IsOutputRedirected && args.SequenceEqual(desktop?new[]{"--desktop","--pipe"}:new[]{"--pipe"}))
            output=new{ax,nc,foreground,minimized,previews,notices};
        Console.Write(JsonSerializer.Serialize(output));
    }
}
