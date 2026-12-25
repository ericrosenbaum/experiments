import AVFoundation

/// The app's audio session. With the "audio" background mode (see project.yml), an app whose
/// session is active and making sound keeps running when the screen locks or another app comes
/// to the front. The web view sets the session's category itself once the page opens the
/// microphone; what is done here is to ask for the same thing early, and to keep the sound
/// coming out of the loudspeaker and not the earpiece.
final class AudioSession {
    static let shared = AudioSession()
    private let session = AVAudioSession.sharedInstance()

    func start() {
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP, .allowBluetooth])
            try session.setActive(true)
        } catch {
            print("Audio session:", error)
        }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    }

    /// With the microphone open and no headphones, iOS likes the earpiece. Send it to the loudspeaker.
    @objc private func routeChanged() {
        guard session.category == .playAndRecord else { return }
        let toEarpiece = session.currentRoute.outputs.contains { $0.portType == .builtInReceiver }
        if toEarpiece { try? session.overrideOutputAudioPort(.speaker) }
    }

    /// After a phone call or an alarm, take the session back so the page can carry on.
    @objc private func interrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
        try? session.setActive(true)
    }
}
