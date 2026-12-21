import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the Vite `dist/` assets (copied into the app bundle as `www/`) over a custom
/// URL scheme so ES module scripts resolve reliably — unlike fragile `file://` loads.
final class LocalAssetSchemeHandler: NSObject, WKURLSchemeHandler {
  static let scheme = "dogfight"

  private let wwwRoot: URL
  private let ioQueue = DispatchQueue(label: "com.cngproductions.dogfight.assets", qos: .userInitiated)

  override init() {
    if let bundled = Bundle.main.resourceURL?.appendingPathComponent("www", isDirectory: true) {
      self.wwwRoot = bundled
    } else {
      self.wwwRoot = URL(fileURLWithPath: "/")
    }
    super.init()
  }

  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    let requestURL = urlSchemeTask.request.url
    ioQueue.async { [wwwRoot] in
      guard let requestURL else {
        Self.fail(urlSchemeTask, with: Self.error(code: NSURLErrorBadURL, message: "Missing URL"))
        return
      }

      guard let fileURL = Self.resolveFileURL(for: requestURL, root: wwwRoot) else {
        Self.fail(urlSchemeTask, with: Self.error(code: NSURLErrorFileDoesNotExist, message: "Not found"))
        return
      }

      do {
        let data = try Data(contentsOf: fileURL)
        let mime = Self.mimeType(for: fileURL)
        let response = URLResponse(
          url: requestURL,
          mimeType: mime,
          expectedContentLength: data.count,
          textEncodingName: mime.hasPrefix("text/") || mime.contains("javascript") || mime.contains("json")
            ? "utf-8"
            : nil
        )
        DispatchQueue.main.async {
          urlSchemeTask.didReceive(response)
          urlSchemeTask.didReceive(data)
          urlSchemeTask.didFinish()
        }
      } catch {
        Self.fail(urlSchemeTask, with: error)
      }
    }
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    // No long-lived streams; in-flight disk reads are allowed to finish harmlessly.
  }

  private static func resolveFileURL(for requestURL: URL, root: URL) -> URL? {
    var path = requestURL.path
    if path.isEmpty || path == "/" {
      path = "/index.html"
    }
    // Strip leading slash and normalize.
    let relative = path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let candidate = root.appendingPathComponent(relative)

    let standardizedRoot = root.standardizedFileURL.path
    let standardizedCandidate = candidate.standardizedFileURL.path
    guard standardizedCandidate.hasPrefix(standardizedRoot) else {
      return nil
    }

    var isDir: ObjCBool = false
    if FileManager.default.fileExists(atPath: standardizedCandidate, isDirectory: &isDir) {
      if isDir.boolValue {
        let index = candidate.appendingPathComponent("index.html")
        return FileManager.default.fileExists(atPath: index.path) ? index : nil
      }
      return candidate
    }
    return nil
  }

  private static func mimeType(for fileURL: URL) -> String {
    let ext = fileURL.pathExtension.lowercased()
    switch ext {
    case "html", "htm": return "text/html"
    case "js", "mjs": return "text/javascript"
    case "css": return "text/css"
    case "json": return "application/json"
    case "svg": return "image/svg+xml"
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "webp": return "image/webp"
    case "gif": return "image/gif"
    case "ico": return "image/x-icon"
    case "woff": return "font/woff"
    case "woff2": return "font/woff2"
    case "ttf": return "font/ttf"
    case "otf": return "font/otf"
    case "wasm": return "application/wasm"
    case "map": return "application/json"
    case "txt": return "text/plain"
    default:
      if let type = UTType(filenameExtension: ext), let mime = type.preferredMIMEType {
        return mime
      }
      return "application/octet-stream"
    }
  }

  private static func error(code: Int, message: String) -> NSError {
    NSError(domain: NSURLErrorDomain, code: code, userInfo: [NSLocalizedDescriptionKey: message])
  }

  private static func fail(_ task: WKURLSchemeTask, with error: Error) {
    DispatchQueue.main.async {
      task.didFailWithError(error)
    }
  }
}
