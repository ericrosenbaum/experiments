import SwiftUI
import UIKit

@main
struct EcholaliatorApp: App {
    init() {
        AudioSession.shared.start()
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                Color(Looper.background).ignoresSafeArea()
                // Below the status bar and the camera, but down to the bottom edge: the page leaves room there itself.
                LooperScreen().ignoresSafeArea(.container, edges: [.bottom, .horizontal])
            }
            .preferredColorScheme(.dark)
        }
    }
}

struct LooperScreen: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> LooperViewController { LooperViewController() }
    func updateUIViewController(_ controller: LooperViewController, context: Context) {}
}

enum Looper {
    /// The page's own background colour, so nothing flashes white while it loads.
    static let background = UIColor(red: 0x12 / 255, green: 0x15 / 255, blue: 0x1B / 255, alpha: 1)
    /// The looper as copied into the app. Add "?ec=0&out=ctx" to try the microphone without the
    /// phone's voice processing when playing from the loudspeaker (see shared/audio-io.js).
    static let bundled = URL(string: "\(BundleSchemeHandler.scheme)://localhost/looper/index.html")!
    /// The looper on the web: used only if the copy in the app is refused the microphone.
    static let online = URL(string: "https://ericrosenbaum.github.io/experiments/echolaliator/looper/")!
}
