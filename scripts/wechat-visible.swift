// AX row selection adapted from dustin573/wechat-mcp. See docs/wechat-mcp-LICENSE.txt.
// stdout is for a private pipe to OpenGod. Never activate, scroll, click, or capture pixels.
import AppKit
import ApplicationServices

func emit(_ status: String, _ texts: [String] = []) -> Never {
    let result: [String: Any] = ["state": status, "visible": texts.count,
        "rows": CommandLine.arguments.contains("--pipe") && isatty(STDOUT_FILENO) == 0 ? texts : []]
    if let data = try? JSONSerialization.data(withJSONObject: result) {FileHandle.standardOutput.write(data)}
    exit(0)
}
func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &v) == .success else {return nil}
    return v
}
func children(_ element: AXUIElement) -> [AXUIElement] {
    value(element, "AXChildren") as? [AXUIElement] ?? []
}
func bounds(_ el: AXUIElement) -> CGRect? {
    guard let p = value(el, "AXPosition"), let s = value(el, "AXSize"),
          CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else {return nil}
    var point = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &point),
          AXValueGetValue(s as! AXValue, .cgSize, &size) else {return nil}
    return CGRect(origin: point, size: size)
}
let bundle = "com.tencent.xinWeChat"
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else {emit("offline")}
guard app.isActive else {emit("background")}
guard AXIsProcessTrusted() else {emit("denied")}
let ax = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(ax, 0.4)
guard let object = value(ax,"AXFocusedWindow"), CFGetTypeID(object) == AXUIElementGetTypeID() else {emit("window")}
let win = object as! AXUIElement
guard let viewport = bounds(win), value(win,"AXMinimized") as? Bool != true else {emit("window")}
var queue = [win], index = 0
while index < queue.count && index < 750 && app.isActive {
    let el = queue[index]
    index += 1
    let identifier = value(el,"AXIdentifier") as? String
    if identifier == "session_list" || identifier == "search_list" {continue}
    if identifier == "chat_message_list" && value(el,"AXRole") as? String == "AXList" {
        guard let area = bounds(el)?.intersection(viewport), !area.isEmpty else {emit("window")}
        var rows = [(CGFloat, String)]()
        for child in children(el).suffix(300) {
            guard value(child,"AXIdentifier") as? String == "chat_bubble_item_view",
                  let rect = bounds(child), !rect.isEmpty, area.contains(rect), app.isActive else {continue}
            let title = value(child,"AXTitle") as? String ?? ""
            let text = (title.isEmpty ? value(child,"AXValue") as? String ?? "" : title)
                .trimmingCharacters(in:.whitespacesAndNewlines)
            if !text.isEmpty && text.count <= 1800 {rows.append((rect.minY, text))}
        }
        guard app.isActive, let current=value(ax,"AXFocusedWindow"), CFEqual(object,current) else {emit("background")}
        emit("ok", rows.sorted { $0.0 < $1.0 }.suffix(60).map { $0.1 })
    }
    if queue.count < 750 {queue.append(contentsOf:children(el).prefix(750 - queue.count))}
}
emit("layout")
