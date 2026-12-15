import AppKit
import ScreenCaptureKit
import CryptoKit

func reply(_ result: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: result) {
        FileHandle.standardOutput.write(data)
    }
}

enum Failure: Error { case changed, access, unsupported, stale, permission }

@MainActor final class Pointer: NSView {
    override var isFlipped: Bool { true }
    var elapsed: CGFloat = 0
    var tip = CGPoint.zero
    let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion

    override func draw(_ dirtyRect: NSRect) {
        let blue = NSColor(srgbRed: 0.10, green: 0.39, blue: 0.98, alpha: 1)
        let light = NSColor(srgbRed: 0.29, green: 0.69, blue: 1, alpha: 1)
        let press = min(1, max(0, (elapsed - 0.21) / 0.52))
        if !reduceMotion && press > 0 && press < 1 {
            let r = 4 + 16 * (1 - pow(1 - press, 2))
            let circle = NSBezierPath(ovalIn: NSRect(x: tip.x-r, y: tip.y-r, width: r*2, height: r*2))
            blue.withAlphaComponent(0.15 * (1-press)).setFill()
            circle.fill()
            light.withAlphaComponent(1-press).setStroke()
            circle.lineWidth = 2
            circle.stroke()
        }

        let travel = reduceMotion ? 0 : pow(max(0, 1-elapsed/0.21), 3)
        let scale = reduceMotion ? 1 : 1 - 0.17 * sin(.pi * min(1, press*2))
        let dx: CGFloat = tip.x + 64 > bounds.width && tip.x > bounds.midX ? -1 : 1
        let dy: CGFloat = tip.y + 44 > bounds.height && tip.y > bounds.midY ? -1 : 1
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        var move = AffineTransform()
        move.translate(x: tip.x + dx*travel*32, y: tip.y + dy*(travel*17 + 4*sin(.pi*travel)))
        (move as NSAffineTransform).concat()
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 3
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.26)
        shadow.shadowOffset = NSSize(width: 0, height: -1)
        shadow.set()
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: 0, y: 2))
        arrow.curve(to: NSPoint(x: 2, y: 0), controlPoint1: NSPoint(x: -0.5, y: 0.4), controlPoint2: NSPoint(x: 0.4, y: -0.5))
        arrow.line(to: NSPoint(x: 18, y: 7))
        arrow.curve(to: NSPoint(x: 18, y: 9.5), controlPoint1: NSPoint(x: 19.5, y: 7.6), controlPoint2: NSPoint(x: 19.5, y: 9))
        arrow.line(to: NSPoint(x: 11.6, y: 11.4))
        arrow.line(to: NSPoint(x: 9.5, y: 18))
        arrow.curve(to: NSPoint(x: 7, y: 18), controlPoint1: NSPoint(x: 9, y: 19.5), controlPoint2: NSPoint(x: 7.6, y: 19.5))
        arrow.close()
        var fit = AffineTransform()
        fit.scale(x: scale*dx, y: scale*dy)
        arrow.transform(using: fit)
        arrow.lineJoinStyle = .round
        arrow.lineWidth = 3
        NSColor.white.setStroke()
        arrow.stroke()
        NSShadow().set()
        NSGradient(starting: light, ending: blue)?.draw(in: arrow, angle: 65)
        let label = NSRect(x: dx > 0 ? 14 : -58, y: dy > 0 ? 15 : -33, width: 44, height: 18)
        guard bounds.contains(label.offsetBy(dx: tip.x, dy: tip.y)) else { return }
        let badge = NSBezierPath(roundedRect: label, xRadius: 9, yRadius: 9)
        shadow.set()
        blue.setFill()
        badge.fill()
        NSShadow().set()
        NSColor.white.withAlphaComponent(0.82).setStroke()
        badge.lineWidth = 1
        badge.stroke()
        let text = NSAttributedString(string: "Докки", attributes: [
            .font: NSFont.systemFont(ofSize: 10.5, weight: .semibold), .foregroundColor: NSColor.white])
        text.draw(at: CGPoint(x: label.midX-text.size().width/2, y: label.midY-text.size().height/2))
    }
}

@MainActor func indicate(_ point: CGPoint, window: CGWindowID, bounds: CGRect) async -> String? {
    guard let top = NSScreen.screens.first?.frame.maxY,
          let screen = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: point.x, y: top-point.y)) })
    else { return "hidden" }
    let visible = screen.visibleFrame
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .excludeDesktopElements], window)
            as? [[String:Any]] else { return "hidden" }
    for info in list {
        guard let dict = info[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: dict), rect.contains(point) else { continue }
        // прозрачные системные поверхности Dock и меню могут занимать всю рабочую область
        if let layer = info[kCGWindowLayer as String] as? Int,
           [CGWindowLevelForKey(.dockWindow), CGWindowLevelForKey(.statusWindow)].contains(Int32(layer)),
           visible.contains(CGPoint(x: point.x, y: top-point.y)), rect.width >= visible.width { continue }
        return "occluded"
    }
    // панель содержит только стрелку и обрезана по окну. Снимок остаётся в Докки
    let area = CGRect(x: point.x-96, y: point.y-60, width: 192, height: 120).intersection(bounds)
    guard !area.isEmpty else { return "hidden" }
    let frame = NSRect(x: area.minX, y: top-area.maxY, width: area.width, height: area.height)
    let view = Pointer(frame: NSRect(origin: .zero, size: area.size))
    view.tip = CGPoint(x: point.x-area.minX, y: point.y-area.minY)
    let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.ignoresMouseEvents = true
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.hidesOnDeactivate = false
    panel.sharingType = .none
    panel.collectionBehavior = [.fullScreenAuxiliary, .transient, .ignoresCycle]
    panel.contentView = view
    panel.order(.above, relativeTo: Int(window))
    defer { panel.orderOut(nil) }
    guard panel.isVisible else { return "hidden" }
    // действие уже выполнено. Пока виден указатель, агент может проверять результат
    reply(["ok": true, "cursor": "point"])
    let start = ProcessInfo.processInfo.systemUptime
    var nextCheck: CGFloat = 0
    repeat {
        let elapsed = ProcessInfo.processInfo.systemUptime - start
        if elapsed >= nextCheck {
            guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], window) as? [[String:Any]],
                  let info = list.first, info[kCGWindowIsOnscreen as String] as? Bool == true,
                  let dict = info[kCGWindowBounds as String] as? NSDictionary,
                  CGRect(dictionaryRepresentation: dict) == bounds else { break }
            nextCheck = elapsed + 0.1
        }
        panel.alphaValue = min(1, max(0, (3-elapsed)/0.38))
        if view.elapsed < 0.74 {
            view.elapsed = elapsed
            view.display()
        }
        let idle = elapsed > 0.75 && elapsed < 2.6
        try? await Task.sleep(nanoseconds: idle ? 80_000_000 : 16_666_667)
    } while panel.alphaValue > 0
    return nil
}

@available(macOS 14.0, *)
@MainActor func run() async throws {
    // в консольном процессе до создания фильтра нужна связь с WindowServer
    NSApplication.shared.setActivationPolicy(.accessory)
    let args = CommandLine.arguments
    guard args.count > 1, CGPreflightScreenCaptureAccess() else { throw Failure.access }
    var launched: NSRunningApplication?
    if args[1] == "native-open" {
        guard args.count == 3, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: args[2])?.resolvingSymlinksInPath(),
              url.path.hasPrefix("/System/Applications/") || url.path.hasPrefix("/Applications/"),
              url.pathExtension == "app", Bundle(url: url)?.bundleIdentifier == args[2] else { throw Failure.unsupported }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.addsToRecentItems = false
        config.promptsUserIfNeeded = false
        config.allowsRunningApplicationSubstitution = false
        launched = try await NSWorkspace.shared.openApplication(at: url, configuration: config)
        guard launched?.bundleIdentifier == args[2] else { throw Failure.changed }
    }
    var content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    if let app = launched {
        for _ in 0..<12 {
            if content.windows.contains(where: { $0.windowLayer == 0 && $0.owningApplication?.processID == app.processIdentifier }) { break }
            try await Task.sleep(nanoseconds: 250_000_000)
            content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        }
    }
    let windows = content.windows.filter { $0.windowLayer == 0 && $0.owningApplication != nil &&
        $0.frame.width > 40 && $0.frame.height > 40 }
    if args[1] == "native-windows" || launched != nil {
        let items: [[String: Any]] = windows.filter { launched == nil || $0.owningApplication?.processID == launched?.processIdentifier }.prefix(80).map { w in
            ["window": String(w.windowID), "pid": Int(w.owningApplication!.processID),
             "app": w.owningApplication!.applicationName, "bundle": w.owningApplication!.bundleIdentifier]
        }
        reply(["ok": true, "windows": items])
        return
    }
    guard args.count >= 6, let w = windows.first(where: { String($0.windowID) == args[2] }),
          let app = w.owningApplication, String(app.processID) == args[3],
          app.applicationName == args[4], w.frame.width < 16000, w.frame.height < 16000 else { throw Failure.changed }
    let filter = SCContentFilter(desktopIndependentWindow: w)
    let config = SCStreamConfiguration()
    let scale = min(1.0, 1568.0 / max(w.frame.width, w.frame.height))
    config.width = Int(w.frame.width * scale)
    config.height = Int(w.frame.height * scale)
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    // метаданные PNG могут отличаться при одинаковом окне, поэтому сравниваем пиксели в sRGB
    guard image.height >= 3, image.width >= 3 else { throw Failure.changed }
    let stride = image.width * 4
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                              bytesPerRow: image.width * 4, space: space,
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
          let pixels = ctx.data else { throw Failure.access }
    ctx.clear(CGRect(x: 0, y: 0, width: image.width, height: image.height))
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    var hash = SHA256()
    hash.update(data: Data("\(image.width)x\(image.height)".utf8))
    // нижняя строка рамки WindowServer меняется при неподвижном окне. Не принимаем действия по ней.
    hash.update(data: Data(bytes: pixels, count: stride * (image.height-1)))
    let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
    if args[1] == "native-view" {
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else { throw Failure.access }
        try png.write(to: URL(fileURLWithPath: args[5]), options: .withoutOverwriting)
        reply(["ok": true, "digest": digest])
        return
    }
    guard AXIsProcessTrusted() else { throw Failure.permission }
    guard args.count == 8, digest == args[5], let x = Float(args[6]), let y = Float(args[7]) else { throw Failure.stale }
    guard x >= 0, x < 1000, y >= 0, y < 1000, Float(image.height)*y/1000 < Float(image.height-1)
        else { throw Failure.unsupported }
    let root = AXUIElementCreateApplication(app.processID)
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(root, Float(w.frame.minX) + x * Float(w.frame.width)/1000,
        Float(w.frame.minY) + y * Float(w.frame.height)/1000, &hit) == .success, let element = hit else { throw Failure.changed }
    func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success ? value : nil
    }
    guard let parent = attribute(element, kAXWindowAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { throw Failure.changed }
    let window = parent as! AXUIElement
    var origin = CGPoint.zero
    var size = CGSize.zero
    guard let pos = attribute(window, kAXPositionAttribute), let dim = attribute(window, kAXSizeAttribute),
          CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(dim) == AXValueGetTypeID(),
          AXValueGetValue(pos as! AXValue, .cgPoint, &origin), AXValueGetValue(dim as! AXValue, .cgSize, &size),
          CGRect(origin: origin, size: size) == w.frame,
          windows.filter({$0.owningApplication?.processID == app.processID && $0.frame == w.frame}).count == 1,
          attribute(element, kAXSubroleAttribute) as? String != "AXSecureTextField" else { throw Failure.changed }
    let rel = CGPoint(x: CGFloat(x)/1000, y: CGFloat(y)/1000)
    let point = CGPoint(x: w.frame.minX + rel.x*w.frame.width, y: w.frame.minY + rel.y*w.frame.height)
    if args[1] == "native-click" {
        guard AXUIElementPerformAction(element, kAXPressAction as CFString) == .success else { throw Failure.unsupported }
    } else {
        guard args[1] == "native-fill", attribute(element, kAXRoleAttribute) as? String == "AXTextField",
              attribute(element, kAXValueAttribute) as? String == "",
              let text = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8),
              AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString) == .success
              else { throw Failure.unsupported }
    }
    if let cursor = await indicate(point, window: w.windowID, bounds: w.frame) {
        reply(["ok": true, "cursor": cursor])
    }
}

@main struct WindowTool {
    static func main() async {
        do {
            if #available(macOS 14.0, *) { try await run() } else { throw Failure.unsupported }
        } catch Failure.access { reply(["ok": false, "error": "Проверьте доступ к записи экрана"]) }
        catch Failure.stale { reply(["ok": false, "error": "Изображение окна изменилось. Нужен свежий снимок"]) }
        catch Failure.permission { reply(["ok": false, "error": "Проверьте разрешение в разделе «Универсальный доступ» macOS"]) }
        catch Failure.unsupported { reply(["ok": false, "error": "Действие недоступно для этого элемента"]) }
        catch { reply(["ok": false, "error": "Проверьте права, окно и получите свежий снимок"]) }
    }
}
