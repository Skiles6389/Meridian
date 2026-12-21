import UIKit
import WebKit

/// Full-screen WKWebView host for the Vite-built Dogfight bundle.
final class GameViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
  private var webView: WKWebView!
  private let schemeHandler = LocalAssetSchemeHandler()
  private var studioBootOverlay: UIView?
  private var studioBootDismissed = false

  private static let studioLogoMaxWidth: CGFloat = 240
  private static let studioLogoAspect: CGFloat = 1220.0 / 1440.0
  private static let studioBootHold: TimeInterval = 1.2
  private static let studioBootFade: TimeInterval = 0.3

  override var prefersStatusBarHidden: Bool { true }
  override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }
  override var prefersHomeIndicatorAutoHidden: Bool { true }

  override func viewDidLoad() {
    super.viewDidLoad()
    // Match LaunchScreen.storyboard so the studio logo handoff has no color flash.
    view.backgroundColor = .black
    configureWebView()
    installStudioBootOverlay()
    loadGame()
  }

  private func configureWebView() {
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(schemeHandler, forURLScheme: LocalAssetSchemeHandler.scheme)
    config.defaultWebpagePreferences.allowsContentJavaScript = true
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.allowsInlineMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    // Persistent store so localStorage (`meridian.meta.v1` / `meridian.run.v1`) survives launches.
    config.websiteDataStore = .default()

    if #available(iOS 15.4, *) {
      config.preferences.isElementFullscreenEnabled = true
    }

    // Harden viewport behavior: no rubber-band bounce, no pinch/double-tap zoom.
    let bootJS = """
    (function () {
      var root = document.documentElement;
      root.style.overscrollBehavior = 'none';
      document.addEventListener('gesturestart', function (e) { e.preventDefault(); }, { passive: false });
      document.addEventListener('gesturechange', function (e) { e.preventDefault(); }, { passive: false });
      document.addEventListener('gestureend', function (e) { e.preventDefault(); }, { passive: false });
      var lastTouchEnd = 0;
      document.addEventListener('touchend', function (e) {
        var now = Date.now();
        if (now - lastTouchEnd <= 300) e.preventDefault();
        lastTouchEnd = now;
      }, { passive: false });
    })();
    """
    let userScript = WKUserScript(source: bootJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
    config.userContentController.addUserScript(userScript)

    let webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    webView.scrollView.bounces = false
    webView.scrollView.alwaysBounceVertical = false
    webView.scrollView.alwaysBounceHorizontal = false
    webView.scrollView.showsVerticalScrollIndicator = false
    webView.scrollView.showsHorizontalScrollIndicator = false
    webView.scrollView.minimumZoomScale = 1
    webView.scrollView.maximumZoomScale = 1
    webView.scrollView.pinchGestureRecognizer?.isEnabled = false
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.allowsBackForwardNavigationGestures = false
    if #available(iOS 16.4, *) {
      webView.isInspectable = true
    }

    webView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(webView)
    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: view.topAnchor),
      webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
    ])
    self.webView = webView
  }

  /// Black + StudioLogo overlay matching LaunchScreen.storyboard for a seamless boot intro.
  private func installStudioBootOverlay() {
    let overlay = UIView()
    overlay.backgroundColor = .black
    overlay.isUserInteractionEnabled = true
    overlay.translatesAutoresizingMaskIntoConstraints = false
    overlay.accessibilityViewIsModal = true

    let logo = UIImageView(image: UIImage(named: "StudioLogo"))
    logo.contentMode = .scaleAspectFit
    logo.translatesAutoresizingMaskIntoConstraints = false
    logo.isAccessibilityElement = true
    logo.accessibilityLabel = "CnG Productions"
    overlay.addSubview(logo)

    // On top of the WKWebView from the first frame while the game loads underneath.
    view.addSubview(overlay)
    view.bringSubviewToFront(overlay)

    let preferredWidth = logo.widthAnchor.constraint(equalToConstant: Self.studioLogoMaxWidth)
    preferredWidth.priority = .defaultHigh // 750 — yields to safe-area margins when needed

    NSLayoutConstraint.activate([
      overlay.topAnchor.constraint(equalTo: view.topAnchor),
      overlay.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      overlay.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      overlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),

      logo.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
      logo.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
      logo.widthAnchor.constraint(lessThanOrEqualToConstant: Self.studioLogoMaxWidth),
      preferredWidth,
      logo.widthAnchor.constraint(
        lessThanOrEqualTo: overlay.safeAreaLayoutGuide.widthAnchor,
        constant: -48
      ),
      logo.heightAnchor.constraint(equalTo: logo.widthAnchor, multiplier: Self.studioLogoAspect),
      logo.heightAnchor.constraint(
        lessThanOrEqualTo: overlay.safeAreaLayoutGuide.heightAnchor,
        constant: -48
      ),
      logo.leadingAnchor.constraint(
        greaterThanOrEqualTo: overlay.safeAreaLayoutGuide.leadingAnchor,
        constant: 24
      ),
      logo.trailingAnchor.constraint(
        lessThanOrEqualTo: overlay.safeAreaLayoutGuide.trailingAnchor,
        constant: -24
      ),
    ])

    let tap = UITapGestureRecognizer(target: self, action: #selector(skipStudioBoot))
    overlay.addGestureRecognizer(tap)
    studioBootOverlay = overlay

    DispatchQueue.main.asyncAfter(deadline: .now() + Self.studioBootHold) { [weak self] in
      self?.dismissStudioBoot(animated: true)
    }
  }

  @objc private func skipStudioBoot() {
    dismissStudioBoot(animated: false)
  }

  private func dismissStudioBoot(animated: Bool) {
    guard !studioBootDismissed, let overlay = studioBootOverlay else { return }
    studioBootDismissed = true
    studioBootOverlay = nil

    let shouldFade = animated && !UIAccessibility.isReduceMotionEnabled
    if shouldFade {
      UIView.animate(
        withDuration: Self.studioBootFade,
        animations: { overlay.alpha = 0 },
        completion: { _ in overlay.removeFromSuperview() }
      )
    } else {
      overlay.removeFromSuperview()
    }
  }

  private func loadGame() {
    guard let url = URL(string: "\(LocalAssetSchemeHandler.scheme)://local/index.html") else {
      assertionFailure("Invalid game URL")
      return
    }
    webView.load(URLRequest(url: url))
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    if url.scheme == LocalAssetSchemeHandler.scheme || url.scheme == "about" {
      decisionHandler(.allow)
      return
    }
    // Keep gameplay inside the wrapper; open external links in Safari if any appear.
    if navigationAction.navigationType == .linkActivated {
      UIApplication.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.cancel)
  }
}
