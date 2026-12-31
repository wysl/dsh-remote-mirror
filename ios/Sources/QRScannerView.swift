import AVFoundation
import SwiftUI

struct ScannedQRResult {
    let rawUrl: URL
    let baseUrl: String
    let extraUrls: [String]
    let suggestedName: String
    let isLocalHost: Bool
}

struct QRScannerSheet: View {
    let onScanned: (ScannedQRResult) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var torchOn = false
    @State private var permissionDenied = false
    @State private var statusMessage = "对准 PC 端 DSH 生成的配对二维码"

    var body: some View {
        ZStack {
            if permissionDenied {
                VStack(spacing: 16) {
                    Image(systemName: "camera.fill")
                        .font(.system(size: 42))
                        .foregroundStyle(.secondary)
                    Text("未开启相机权限")
                        .font(.title3.bold())
                    Text("请在「设置 → DSH Remote → 相机」中允许访问，以扫描 PC 端配对二维码。")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 32)
                    Button("打开系统设置") {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }
                    .buttonStyle(.borderedProminent)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(.systemBackground))
            } else {
                CameraPreviewRepresentable(
                    torchOn: $torchOn,
                    onPermissionDenied: { permissionDenied = true },
                    onCodeDetected: handleCode
                )
                .ignoresSafeArea()

                // Sleek viewfinder overlay
                VStack {
                    HStack {
                        Button {
                            dismiss()
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 38, height: 38)
                                .background(.ultraThinMaterial, in: Circle())
                        }
                        Spacer()
                        Button {
                            torchOn.toggle()
                        } label: {
                            Image(systemName: torchOn ? "flashlight.on.fill" : "flashlight.off.fill")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(torchOn ? .yellow : .white)
                                .frame(width: 38, height: 38)
                                .background(.ultraThinMaterial, in: Circle())
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 18)

                    Spacer()

                    RoundedRectangle(cornerRadius: 26, style: .continuous)
                        .strokeBorder(
                            LinearGradient(
                                colors: [Color.cyan, Color.indigo],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            ),
                            lineWidth: 3
                        )
                        .frame(width: 250, height: 250)
                        .shadow(color: .cyan.opacity(0.45), radius: 14)

                    Text(statusMessage)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(.ultraThinMaterial, in: Capsule())
                        .padding(.top, 24)

                    Spacer()
                }
            }
        }
    }

    private func handleCode(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              (scheme == "https" || scheme == "http"),
              let host = url.host else {
            statusMessage = "不是有效的 DSH 网关地址二维码"
            return
        }
        let generator = UINotificationFeedbackGenerator()
        generator.notificationOccurred(.success)
        let baseUrl = ServerURLHelper.extractBaseURL(from: url)
        let isLocal = ServerURLHelper.isLikelyLocalHost(host)

        // Parse optional bundled extra endpoints (?alts=url1,url2) & PC hostname (?host=My-PC)
        let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let rawAlts = comps?.queryItems?.first(where: { $0.name == "alts" })?.value ?? ""
        var extraUrls: [String] = []
        var seen = Set<String>([ServerURLHelper.normalize(baseUrl).lowercased()])
        for part in rawAlts.split(separator: ",") {
            let norm = ServerURLHelper.normalize(String(part))
            guard !norm.isEmpty,
                  let parsed = URL(string: norm),
                  let sch = parsed.scheme?.lowercased(),
                  (sch == "https" || sch == "http"),
                  parsed.host != nil else { continue }
            let key = norm.lowercased()
            if !seen.contains(key) {
                seen.insert(key)
                extraUrls.append(norm)
            }
            if extraUrls.count >= 2 { break }
        }

        let hostHint = comps?.queryItems?.first(where: { $0.name == "host" })?.value?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let suggestedName = hostHint.isEmpty ? host : String(hostHint.prefix(48))

        onScanned(
            ScannedQRResult(
                rawUrl: url,
                baseUrl: baseUrl,
                extraUrls: extraUrls,
                suggestedName: suggestedName,
                isLocalHost: isLocal
            )
        )
        dismiss()
    }
}

private struct CameraPreviewRepresentable: UIViewControllerRepresentable {
    @Binding var torchOn: Bool
    let onPermissionDenied: () -> Void
    let onCodeDetected: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let vc = QRScannerViewController()
        vc.onPermissionDenied = onPermissionDenied
        vc.onCodeDetected = onCodeDetected
        return vc
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {
        uiViewController.setTorch(torchOn)
    }
}

private final class QRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onPermissionDenied: (() -> Void)?
    var onCodeDetected: ((String) -> Void)?

    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var hasReported = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        checkPermissionAndStart()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        setTorch(false)
        if session.isRunning {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.session.stopRunning()
            }
        }
    }

    func setTorch(_ on: Bool) {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else { return }
        try? device.lockForConfiguration()
        device.torchMode = on ? .on : .off
        device.unlockForConfiguration()
    }

    private func checkPermissionAndStart() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            configureSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.configureSession()
                    } else {
                        self?.onPermissionDenied?()
                    }
                }
            }
        default:
            DispatchQueue.main.async { [weak self] in
                self?.onPermissionDenied?()
            }
        }
    }

    private func configureSession() {
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            return
        }
        session.addInput(input)

        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]

        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        previewLayer = preview

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.session.startRunning()
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !hasReported,
              let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              obj.type == .qr,
              let value = obj.stringValue else { return }
        hasReported = true
        session.stopRunning()
        onCodeDetected?(value)
    }
}
