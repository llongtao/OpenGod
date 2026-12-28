// --desktop reads only Notification Center. The separate WeChat mode can read session previews.
// Never activate a window, navigate, expand a notification or capture the display.
import AppKit
import ApplicationServices

func attr(_ e: AXUIElement,_ key:String)->CFTypeRef? {
    var value:CFTypeRef?
    guard AXUIElementCopyAttributeValue(e,key as CFString,&value) == .success else {return nil}
    return value
}
func str(_ e:AXUIElement,_ key:String)->String { attr(e,key) as? String ?? "" }
func kids(_ e:AXUIElement)->[AXUIElement] { attr(e,"AXChildren") as? [AXUIElement] ?? [] }
func windows(_ app:NSRunningApplication)->[AXUIElement] {
    let ax=AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(ax,0.25)
    return attr(ax,"AXWindows") as? [AXUIElement] ?? []
}
func walk(_ roots:[AXUIElement],_ limit:Int,_ visitor:(AXUIElement,String)->Bool) {
    var q=Array(roots.prefix(10)),i=0
    while i<q.count && i<limit {
        let e=q[i]
        i+=1
        let identifier=str(e,"AXIdentifier")
        if visitor(e,identifier) && q.count<limit {
            q.append(contentsOf:kids(e).prefix(limit-q.count))
        }
    }
}
// In desktop mode only inspect Notification Center. Never traverse a chat window.
let desktop=CommandLine.arguments.contains("--desktop")
var previews=[String](), notices=[[String:String]]()
var wx="offline",nc="offline",minimized=false,foreground=false
if !AXIsProcessTrusted() {
    wx="denied";nc="denied"
} else {
    if !desktop, let app=NSRunningApplication.runningApplications(withBundleIdentifier:"com.tencent.xinWeChat").first {
        let wins=windows(app)
        minimized = !wins.isEmpty && wins.allSatisfy{attr($0,"AXMinimized") as? Bool == true}
        foreground=app.isActive
        wx="unavailable"
        walk(wins,220){e,id in
            if id=="session_list" && str(e,"AXRole")=="AXList" {
                wx="ok"
                if let win=attr(e,"AXWindow"), CFGetTypeID(win)==AXUIElementGetTypeID() {
                    minimized=attr(win as! AXUIElement,"AXMinimized") as? Bool ?? false
                }
                for item in kids(e).prefix(120) where str(item,"AXIdentifier").hasPrefix("session") && str(item,"AXRole")=="AXStaticText" {
                    let title=str(item,"AXTitle")
                    if !title.isEmpty && title.utf8.count<=4200 {previews.append(title)}
                }
                return false
            }
            return !["chat_message_list","search_list"].contains(id) && !["AXList","AXTable","AXTextArea"].contains(str(e,"AXRole"))
        }
    }
    if let app=NSRunningApplication.runningApplications(withBundleIdentifier:"com.apple.notificationcenterui").first {
        nc="ok"
        walk(windows(app),420){e,id in
            if id.hasPrefix("widget") {return false}
            guard str(e,"AXRole")=="AXGroup" else {return true}
            let parts=kids(e)
            guard let body=parts.first(where:{str($0,"AXIdentifier")=="body"}) else {return true}
            let label=str(e,"AXDescription")
            let isWechat=label.range(of:"^(微信|WeChat|Weixin)([,，、:：\\n]|$)",options:.regularExpression) != nil || id=="com.tencent.xinWeChat"
            guard desktop || isWechat else {return false}
            func value(_ t:AXUIElement)->String {
                let v=str(t,"AXValue")
                return v.isEmpty ? str(t,"AXTitle"):v
            }
            let title=parts.first(where:{str($0,"AXIdentifier")=="title"}).map(value) ?? ""
            let text=value(body)
            if notices.count<40 && text.utf8.count<=4200 && title.utf8.count<=500 {
                if desktop {
                    let header=parts.first(where:{["appName","applicationName","app-name"].contains(str($0,"AXIdentifier"))}).map(value) ?? ""
                    // AXDescription may concatenate the app, title, message and a changing relative time.
                    // Do not use that entire field as the identity of a notification.
                    var prefix=label
                    for component in [title,text] where !component.isEmpty {
                        if let range=prefix.range(of:component) {prefix=String(prefix[..<range.lowerBound])}
                    }
                    let separators=CharacterSet(charactersIn:",，、:：\n·•")
                    let name=(prefix.components(separatedBy:separators).first ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
                    let appName=name.utf8.count<=80 && !name.isEmpty && name != label ? name : "其他应用"
                    let source=isWechat ? "WeChat" : (!header.isEmpty ? header : appName)
                    if !source.isEmpty && source.utf8.count<=180 && !text.isEmpty {
                        notices.append(["app":source,"title":title,"body":text])
                    }
                } else {notices.append(["peer":title,"body":text])}
            }
            return false
        }
    }
}
var output:[String:Any]=["ax":wx,"nc":nc,"minimized":minimized,"foreground":foreground,"previewCount":previews.count,"noticeCount":notices.count]
if CommandLine.arguments.contains("--pipe") && isatty(STDOUT_FILENO)==0 {
    output["previews"]=previews
    output["notices"]=notices
}
if let data=try? JSONSerialization.data(withJSONObject:output){FileHandle.standardOutput.write(data)}
