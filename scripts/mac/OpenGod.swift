import AppKit
import Foundation
import CoreImage

if CommandLine.arguments.dropFirst().first == "--android-qr" {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard data.count < 512, let f = CIFilter(name:"CIQRCodeGenerator") else {exit(1)}
    f.setValue(data, forKey:"inputMessage")
    f.setValue("M",forKey:"inputCorrectionLevel")
    guard let qr = f.outputImage else {exit(1)}
    let white = CIImage(color:CIColor.white).cropped(to:qr.extent.insetBy(dx:-4,dy:-4))
    let output = qr.composited(over:white).transformed(by:CGAffineTransform(scaleX:8,y:8))
    guard let png = CIContext().pngRepresentation(of:output,format:.RGBA8,colorSpace:CGColorSpaceCreateDeviceRGB()) else {exit(1)}
    FileHandle.standardOutput.write(png)
    exit(0)
}

let bundle = Bundle.main.bundleURL
let helpers = bundle.appendingPathComponent("Contents/Helpers")
let weflow = helpers.appendingPathComponent("WeFlow-Lite.app")
let address = "http://127.0.0.1:5279/"

// Only the bundled application may own the listener used for a bundled grant.
func checkListener(_ text: String) -> Bool {
    guard let port = UInt16(text), port >= 1024 else { return false }
    let p = Process(), result = Pipe()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
    p.arguments = ["-nP", "-t", "-iTCP:\(port)", "-sTCP:LISTEN"]
    p.standardOutput = result
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return false }
    let data = result.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    let ids = String(decoding: data, as: UTF8.self).split(separator: "\n")
    guard p.terminationStatus == 0, ids.count == 1, let pid = Int32(ids[0]),
          let app = NSRunningApplication(processIdentifier: pid) else { return false }
    return app.bundleIdentifier == "com.weflow.lite" &&
        app.bundleURL?.resolvingSymlinksInPath().path == weflow.resolvingSymlinksInPath().path
}

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--verify-listener" {
    exit(checkListener(CommandLine.arguments[2]) ? 0 : 1)
}

// Only the foreground bundled helper. Never accept terms, pick accounts/chats,
// create a grant, read credentials, monitor the pasteboard or operate WeChat.
func bundledClient() -> NSRunningApplication? {
    NSRunningApplication.runningApplications(withBundleIdentifier: "com.weflow.lite").first {
        $0.bundleURL?.resolvingSymlinksInPath().path == weflow.resolvingSymlinksInPath().path
    }
}

func discoverPort() -> UInt16? {
    guard let app = bundledClient() else { return nil }
    let p = Process(), result = Pipe()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
    p.arguments = ["-nP","-a","-p",String(app.processIdentifier),"-iTCP","-sTCP:LISTEN","-Fn"]
    p.standardOutput = result
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { return nil }
    let data = result.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    let prefix = "n127.0.0.1:"
    let ports = String(decoding: data, as: UTF8.self).split(separator: "\n")
        .filter { $0.hasPrefix(prefix) }.compactMap { UInt16($0.dropFirst(prefix.count)) }
    guard p.terminationStatus == 0, ports.count == 1, checkListener(String(ports[0])) else {return nil}
    return ports[0]
}

func attribute(_ e: AXUIElement, _ key: String) -> CFTypeRef? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e,key as CFString,&v) == .success else {return nil}
    return v
}

func prepareForm() -> String {
    guard AXIsProcessTrusted() else {return "manual"}
    let end = ProcessInfo.processInfo.systemUptime + 180
    var pressed = Set<String>(), initialized = false
    while ProcessInfo.processInfo.systemUptime < end && getppid() != 1 {
        Thread.sleep(forTimeInterval: 0.8)
        guard let client = bundledClient(), client.isActive else {continue}
        let app = AXUIElementCreateApplication(client.processIdentifier)
        AXUIElementSetMessagingTimeout(app,0.3)
        if !initialized {
            AXUIElementSetAttributeValue(app,"AXManualAccessibility" as CFString,kCFBooleanTrue)
            initialized = true
            continue
        }
        guard let win = attribute(app,"AXFocusedWindow"), CFGetTypeID(win) == AXUIElementGetTypeID() else {continue}
        var queue = [win as! AXUIElement], index = 0
        var buttons = [String:AXUIElement](), name: AXUIElement?
        while index < queue.count && index < 850 && client.isActive {
            let item=queue[index]
            index += 1
            let role=attribute(item,"AXRole") as? String ?? ""
            if role == "AXButton" || role == "AXTextField" {
                for key in ["AXTitle","AXDescription"] {
                    guard let label = attribute(item,key) as? String else { continue }
                    if role == "AXTextField" && label == "应用名称" {name=item}
                    if role == "AXButton" && ["数据集成","开启服务","停止服务","添加应用","创建授权","复制凭据","刷新集成状态"].contains(label) {
                        buttons[label]=item
                    }
                }
            } else if ["AXWindow","AXGroup","AXWebArea","AXScrollArea","AXSplitGroup","AXToolbar","AXList","AXSection","AXLandmarkNavigation","AXTabGroup"].contains(role) {
                queue.append(contentsOf:(attribute(item,"AXChildren") as? [AXUIElement] ?? []).prefix(850-queue.count))
            }
        }
        guard client.isActive, let current=attribute(app,"AXFocusedWindow"), CFEqual(win,current) else {continue}
        if buttons["复制凭据"] != nil {return "copy"}
        func press(_ label:String) {
            guard !pressed.contains(label), let b=buttons[label], client.isActive,
                  attribute(b,"AXEnabled") as? Bool == true else {return}
            if AXUIElementPerformAction(b,kAXPressAction as CFString) == .success {pressed.insert(label)}
        }
        if buttons["添加应用"] == nil {press("数据集成");continue}
        guard buttons["刷新集成状态"] != nil else {continue}
        if buttons["开启服务"] != nil {press("开启服务");continue}
        guard buttons["停止服务"] != nil else {continue}
        if buttons["创建授权"] == nil {press("添加应用");continue}
        if let field=name,client.isActive,attribute(field,"AXValue") as? String == "" {
            AXUIElementSetAttributeValue(field,kAXValueAttribute as CFString,"OpenGod" as CFString)
        }
        return "choose"
    }
    return "manual"
}

// Both entry points require a user click. Only macOS can grant access.
func showAccessibilitySettings() -> Bool {
    if !AXIsProcessTrusted() {
        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    }
    return NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
}

if CommandLine.arguments.count == 2 {
    if CommandLine.arguments[1] == "--accessibility-settings" {
        exit(showAccessibilitySettings() ? 0 : 1)
    }
    if CommandLine.arguments[1] == "--wechat-port" {
        guard let port=discoverPort() else {exit(1)}
        print(port); exit(0)
    }
    if CommandLine.arguments[1] == "--prepare-wechat" {print(prepareForm());exit(0)}
}

final class App: NSObject, NSApplicationDelegate {
    let service = Process()
    var item: NSStatusItem?
    var ready = false
    var quitting = false
    var pending = ""
    func applicationDidFinishLaunching(_ notification: Notification) {
        let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        status.button?.title = "OpenGod"
        let menu = NSMenu()
        for (title, selector) in [("打开工作台", #selector(dashboard)), ("通知感知", #selector(connect)),
                                  ("辅助功能权限…", #selector(accessibility)),
                                  ("退出 OpenGod", #selector(quit))] {
            let entry = NSMenuItem(title: title, action: selector, keyEquivalent: "")
            entry.target = self
            menu.addItem(entry)
        }
        status.menu = menu
        item = status
        let root = bundle.appendingPathComponent("Contents/Resources/app")
        service.executableURL = helpers.appendingPathComponent("node")
        service.arguments = ["server/main.ts"]
        service.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        for key in env.keys where key.hasPrefix("OPENGOD_") || key.hasPrefix("NODE_") { env.removeValue(forKey: key) }
        env["PORT"] = "5279"
        env["PATH"] = helpers.path + ":/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:" + (env["PATH"] ?? "")
        service.environment = env
        let output = Pipe()
        service.standardOutput = output
        service.standardError = FileHandle.nullDevice
        service.standardInput = FileHandle.nullDevice
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async {
                guard let self = self, !self.ready else { return }
                self.pending += String(decoding: data, as: UTF8.self)
                if self.pending.hasPrefix("OpenGod http://127.0.0.1:5279 ·") {
                    self.ready = true
                    self.dashboard()
                }
            }
        }
        service.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async { self?.failed() }
        }
        do { try service.run() } catch { failed() }
    }
    func failed() {
        if quitting { return }
        let alert = NSAlert()
        alert.messageText = ready ? "OpenGod 本机服务已停止" : "OpenGod 本机服务未启动"
        alert.informativeText = "请确认其他 OpenGod 实例已退出，端口 5279 可用，且数据目录可写。"
        alert.runModal()
        quit()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        dashboard()
        return false
    }
    @objc func dashboard() { if ready { NSWorkspace.shared.open(URL(string: address)!) } }
    @objc func accessibility() {
        if AXIsProcessTrusted() { connect(); return }
        _ = showAccessibilitySettings()
    }
    @objc func connect() { if ready { NSWorkspace.shared.open(URL(string: address + "#notifications")!) } }
    @objc func quit() { NSApplication.shared.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        if service.isRunning { service.terminate(); service.waitUntilExit() }
    }
}
let application = NSApplication.shared
let delegate = App()
application.delegate = delegate
application.setActivationPolicy(.accessory)
application.run()
