import AppKit
import ApplicationServices

/// The address of the page a browser window shows, read only through accessibility. Nil unless it's certain. It's for
/// telling which site is open, so it stays in memory and never goes in a log.
enum Address {
    private static let browsers = ["com.google.Chrome", "org.chromium.Chromium", "com.brave.Browser", "com.microsoft.edgemac", "com.vivaldi.Vivaldi",
                                   "com.operasoftware.Opera", "company.thebrowser.Browser", "com.apple.Safari"]

    static func of(_ window: Element, pid: pid_t) -> String? {
        let id = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
        guard browsers.contains(where: { id == $0 || id.hasPrefix($0 + ".") || id == $0 + "TechnologyPreview" }) else { return nil }
        let end = now() + 0.1
        var queue = [window], next = 0, pages: [Element] = []
        while next < queue.count {
            guard next < 800, now() < end else { return nil }         // not all read, so not certain
            let one = queue[next]
            next += 1
            guard let facts = one.values([kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXChildrenAttribute]) else { continue }
            if facts[0] as? String == "AXWebArea" { pages.append(one); continue }
            for name in [facts[1], facts[2]].compactMap({ ($0 as? String)?.lowercased() }) where unsure(name) { return nil }
            queue += (facts[3] as? [AXUIElement] ?? []).map(Element.init)
        }
        // Developer tools and extensions have pages of their own. Two sites side by side leave it open which one he means.
        let sites = pages.compactMap { page in clean(page.value(kAXURLAttribute) as? URL).map { (page, $0) } }
        guard sites.count == 1, let (page, address) = sites.first else { return nil }
        let state = page.values(["AXLoaded", kAXElementBusyAttribute, "AXLoadingProgress"])
        guard state?[0] as? Bool != false, state?[1] as? Bool != true, (state?[2] as? Double ?? 1) >= 1,
              clean(page.value(kAXURLAttribute) as? URL) == address else { return nil }
        return address
    }
    /// A private window, or a page still loading, by the names browsers give their own controls in English.
    private static func unsure(_ name: String) -> Bool {
        ["(incognito)", "inprivate", "(private)", "private browsing"].contains(where: name.contains) || ["incognito", "stop", "stop loading this page"].contains(name)
    }
    /// http and https only, and just the scheme, host, port and path. The rest can hold sign-in details.
    static func clean(_ url: URL?) -> String? {
        guard let url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: true), ["http", "https"].contains(parts.scheme?.lowercased()), parts.host?.isEmpty == false else { return nil }
        (parts.user, parts.password, parts.query, parts.fragment) = (nil, nil, nil, nil)
        return parts.string
    }
}
