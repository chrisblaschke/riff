import AppKit

/// A link to one T3 thread, as T3 writes them: `[title](t3-thread://v2/<environment>/<thread>)`, `<t3-thread://…>`, or the bare
/// address. Nothing else is ever opened. The older v1 form doesn't say which computer the thread is on, so it doesn't count.
enum ThreadLink {
    /// What T3 Code's app opens, or nil if the text is anything but one such link.
    static func address(_ text: String) -> URL? {
        let id = "([A-Za-z0-9][A-Za-z0-9._:%-]*)", link = "t3-thread://v2/\(id)/\(id)"
        let forms = [link, "<\(link)>", "\\[[^\\]\\n]*\\]\\(\(link)\\)"]
        guard text.count < 2000, let parts = forms.lazy.compactMap({ try? Regex($0).wholeMatch(in: text) }).first,
              let computer = parts[1].substring, let thread = parts[2].substring else { return nil }
        // An ID can hold a percent escape of its own, so it's encoded as written.
        func plain(_ id: Substring) -> String { id.addingPercentEncoding(withAllowedCharacters: .init(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._")) ?? "" }
        return URL(string: "t3code://threads/\(plain(computer))/\(plain(thread))")
    }
    /// Also nil if no app here opens them.
    static func read(_ value: Any?) -> URL? {
        guard let text = value as? String, let url = address(text), NSWorkspace.shared.urlForApplication(toOpen: url) != nil else { return nil }
        return url
    }
}
