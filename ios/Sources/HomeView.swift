import SwiftUI

struct HomeView: View {
    @ObservedObject var store: ServerStore
    let onConnect: (ServerProfile, URL) -> Void

    @State private var showScanner = false
    @State private var editingProfile: ServerProfile?
    @State private var showAddSheet = false

    var body: some View {
        ZStack {
            // Deep Liquid Glass backdrop
            LinearGradient(
                colors: [
                    Color(red: 0.04, green: 0.07, blue: 0.16),
                    Color(red: 0.05, green: 0.11, blue: 0.25),
                    Color(red: 0.03, green: 0.05, blue: 0.11),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()

            // Subtle ambient glow blobs
            Circle()
                .fill(Color.cyan.opacity(0.18))
                .frame(width: 280, height: 280)
                .blur(radius: 75)
                .offset(x: -110, y: -260)
                .allowsHitTesting(false)

            Circle()
                .fill(Color.indigo.opacity(0.22))
                .frame(width: 300, height: 300)
                .blur(radius: 85)
                .offset(x: 130, y: 260)
                .allowsHitTesting(false)

            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    heroHeader
                    quickActionsRow
                    hostsSection
                }
                .padding(.horizontal, 18)
                .padding(.top, 16)
                .padding(.bottom, 32)
            }
            .refreshable {
                store.pingAll()
            }
        }
        .preferredColorScheme(.dark)
        .onAppear {
            store.pingAll()
        }
        .sheet(isPresented: $showScanner) {
            QRScannerSheet { result in
                let saved = store.upsertFromQR(
                    baseUrl: result.baseUrl,
                    suggestedName: result.suggestedName,
                    isLocal: result.isLocalHost
                )
                onConnect(saved, result.rawUrl)
            }
        }
        .sheet(isPresented: $showAddSheet) {
            ServerEditorSheet(existing: nil) { profile in
                store.upsert(profile)
                Task { await store.ping(profile) }
            }
        }
        .sheet(item: $editingProfile) { profile in
            ServerEditorSheet(existing: profile) { updated in
                store.upsert(updated)
                Task { await store.ping(updated) }
            }
        }
    }

    private var heroHeader: some View {
        HStack(spacing: 14) {
            ZStack {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [Color(red: 0.06, green: 0.14, blue: 0.34), Color(red: 0.12, green: 0.25, blue: 0.65)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .frame(width: 58, height: 58)
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(Color.cyan.opacity(0.45), lineWidth: 1)
                    )
                Image(systemName: "laptopcomputer.and.iphone")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(LinearGradient(colors: [.cyan, .white], startPoint: .top, endPoint: .bottom))
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("DSH Remote Mirror")
                    .font(.title2.bold())
                    .foregroundStyle(.white)
                Text("单端口完整 PC 桌面 · iOS 26 / 27")
                    .font(.footnote)
                    .foregroundStyle(.white.opacity(0.68))
            }
            Spacer()
        }
        .padding(.top, 8)
    }

    private var quickActionsRow: some View {
        HStack(spacing: 12) {
            Button {
                showScanner = true
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "qrcode.viewfinder")
                        .font(.system(size: 18, weight: .semibold))
                    Text("扫码一键配对")
                        .font(.subheadline.weight(.bold))
                }
                .frame(maxWidth: .infinity)
                .frame(height: 52)
                .background(
                    LinearGradient(colors: [.cyan, Color(red: 0.42, green: 0.45, blue: 0.98)], startPoint: .leading, endPoint: .trailing),
                    in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                )
                .foregroundStyle(Color(red: 0.02, green: 0.05, blue: 0.12))
                .shadow(color: .cyan.opacity(0.32), radius: 14, y: 6)
            }

            Button {
                showAddSheet = true
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus")
                        .font(.system(size: 16, weight: .bold))
                    Text("手动添加")
                        .font(.subheadline.weight(.semibold))
                }
                .frame(width: 118, height: 52)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.22), lineWidth: 1)
                )
                .foregroundStyle(.white)
            }
        }
    }

    private var hostsSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("我的 PC 主机")
                    .font(.headline)
                    .foregroundStyle(.white.opacity(0.92))
                Spacer()
                if !store.profiles.isEmpty {
                    Button {
                        store.pingAll()
                    } label: {
                        Label("测速刷新", systemImage: "arrow.clockwise")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.cyan)
                    }
                }
            }

            if store.profiles.isEmpty {
                emptyStateCard
            } else {
                ForEach(store.profiles) { profile in
                    hostCard(profile)
                }
            }
        }
    }

    private var emptyStateCard: some View {
        VStack(spacing: 12) {
            Image(systemName: "macwindow.badge.plus")
                .font(.system(size: 34))
                .foregroundStyle(.cyan.opacity(0.85))
            Text("还没有已保存的 PC 主机")
                .font(.headline)
                .foregroundStyle(.white)
            Text("在 PC 端 DeepSeek Harness 打开「插件 → 远程桌面镜像」，点击生成配对二维码后用上方「扫码一键配对」即可秒连。")
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.68))
                .multilineTextAlignment(.center)
                .lineSpacing(3)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(Color.white.opacity(0.16), lineWidth: 1)
        )
    }

    private func hostCard(_ profile: ServerProfile) -> some View {
        let status = store.reachability[profile.id] ?? .unknown
        return Button {
            guard let url = profile.baseURL else { return }
            store.markConnected(profile)
            onConnect(profile, url)
        } label: {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .center, spacing: 10) {
                    statusBadge(status)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(profile.name)
                            .font(.headline)
                            .foregroundStyle(.white)
                            .lineLimit(1)
                        Text(profile.displayHost)
                            .font(.caption.monospaced())
                            .foregroundStyle(.white.opacity(0.68))
                            .lineLimit(1)
                    }

                    Spacer()

                    Menu {
                        Button {
                            Task { await store.ping(profile) }
                        } label: {
                            Label("测试连通性", systemImage: "wave.3.right")
                        }
                        Button {
                            editingProfile = profile
                        } label: {
                            Label("编辑主机", systemImage: "pencil")
                        }
                        Button(role: .destructive) {
                            withAnimation { store.delete(profile) }
                        } label: {
                            Label("删除主机", systemImage: "trash")
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle.fill")
                            .font(.system(size: 22))
                            .foregroundStyle(.white.opacity(0.55))
                    }
                }

                HStack(spacing: 8) {
                    tagPill(
                        icon: profile.isHttps ? "lock.shield.fill" : "exclamationmark.shield",
                        text: profile.allowSelfSigned ? "自签 HTTPS" : (profile.isHttps ? "HTTPS 加密" : "HTTP"),
                        tint: profile.isHttps ? .cyan : .orange
                    )
                    tagPill(
                        icon: "display",
                        text: profile.layoutMode == "smart" ? "智能适配" : "\(profile.desktopWidth)px PC",
                        tint: .indigo
                    )
                    Spacer()
                    statusLabel(status)
                }
            }
            .padding(16)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.18), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func statusBadge(_ status: HostReachability) -> some View {
        switch status {
        case .online:
            Circle()
                .fill(Color.green)
                .frame(width: 11, height: 11)
                .shadow(color: .green.opacity(0.8), radius: 5)
        case .checking:
            ProgressView()
                .scaleEffect(0.75)
                .frame(width: 14, height: 14)
        case .offline:
            Circle()
                .fill(Color.pink)
                .frame(width: 11, height: 11)
        case .unknown:
            Circle()
                .fill(Color.gray.opacity(0.6))
                .frame(width: 11, height: 11)
        }
    }

    @ViewBuilder
    private func statusLabel(_ status: HostReachability) -> some View {
        switch status {
        case .online(let ms):
            Text("在线 · \(ms) ms")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.green)
        case .checking:
            Text("检测中…")
                .font(.caption2)
                .foregroundStyle(.white.opacity(0.6))
        case .offline(let reason):
            Text(reason)
                .font(.caption2.weight(.medium))
                .foregroundStyle(.pink)
        case .unknown:
            Text("点击连接")
                .font(.caption2)
                .foregroundStyle(.white.opacity(0.5))
        }
    }

    private func tagPill(icon: String, text: String, tint: Color) -> some View {
        Label(text, systemImage: icon)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(tint.opacity(0.18), in: Capsule())
            .foregroundStyle(.white.opacity(0.92))
    }
}

struct ServerEditorSheet: View {
    let existing: ServerProfile?
    let onSave: (ServerProfile) -> Void

    @Environment(\.dismiss) private var dismiss

    @State private var name: String
    @State private var urlString: String
    @State private var allowSelfSigned: Bool
    @State private var layoutMode: String
    @State private var desktopWidth: Int
    @State private var keepScreenAwake: Bool
    @State private var probeResult: HostReachability?

    private let widthChoices = [1180, 1280, 1366, 1440, 1680]

    init(existing: ServerProfile?, onSave: @escaping (ServerProfile) -> Void) {
        self.existing = existing
        self.onSave = onSave
        _name = State(initialValue: existing?.name ?? "")
        _urlString = State(initialValue: existing?.urlString ?? "")
        _allowSelfSigned = State(initialValue: existing?.allowSelfSigned ?? false)
        _layoutMode = State(initialValue: existing?.layoutMode ?? "smart")
        _desktopWidth = State(initialValue: existing?.desktopWidth ?? 1366)
        _keepScreenAwake = State(initialValue: existing?.keepScreenAwake ?? true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("主机信息") {
                    TextField("备注名称（如：书房主力机）", text: $name)
                    TextField("https://域名:8787 或 https://192.168.x.x:8787", text: $urlString)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }

                Section {
                    Toggle("信任该主机的自签名本地证书", isOn: $allowSelfSigned)
                    Toggle("连接时保持屏幕常亮", isOn: $keepScreenAwake)
                } footer: {
                    Text("自有域名正式 HTTPS 证书请保持关闭；仅在通过局域网 IP + 插件内置自签证书直连时开启。")
                }

                Section("iPhone 14 / 15 / 16 布局模式") {
                    Picker("默认布局", selection: $layoutMode) {
                        Text("智能适配").tag("smart")
                        Text("宽屏").tag("wide")
                        Text("完整 PC").tag("desktop")
                    }
                    .pickerStyle(.segmented)

                    if layoutMode == "desktop" {
                        Picker("完整 PC 宽度", selection: $desktopWidth) {
                            ForEach(widthChoices, id: \.self) { w in
                                Text("\(w) px").tag(w)
                            }
                        }
                        .pickerStyle(.segmented)
                    }
                }

                Section {
                    Button {
                        Task {
                            probeResult = .checking
                            probeResult = await ServerStore.probe(urlString: urlString, allowSelfSigned: allowSelfSigned)
                        }
                    } label: {
                        HStack {
                            Label("测试端口连通性", systemImage: "antenna.radiowaves.left.and.right")
                            Spacer()
                            if let probeResult {
                                switch probeResult {
                                case .checking:
                                    ProgressView()
                                case .online(let ms):
                                    Text("连通 · \(ms) ms").foregroundStyle(.green).font(.caption.bold())
                                case .offline(let reason):
                                    Text(reason).foregroundStyle(.pink).font(.caption.bold())
                                case .unknown:
                                    EmptyView()
                                }
                            }
                        }
                    }
                    .disabled(urlString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .navigationTitle(existing == nil ? "添加 PC 主机" : "编辑主机")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let normalized = ServerURLHelper.normalize(urlString)
                        guard let parsed = URL(string: normalized), parsed.host != nil else { return }
                        let finalName = name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            ? (parsed.host ?? "我的 PC")
                            : name.trimmingCharacters(in: .whitespacesAndNewlines)
                        let profile = ServerProfile(
                            id: existing?.id ?? UUID(),
                            name: finalName,
                            urlString: normalized,
                            allowSelfSigned: allowSelfSigned,
                            desktopWidth: desktopWidth,
                            layoutMode: layoutMode,
                            keepScreenAwake: keepScreenAwake,
                            lastConnectedAt: existing?.lastConnectedAt
                        )
                        onSave(profile)
                        dismiss()
                    }
                    .disabled(URL(string: ServerURLHelper.normalize(urlString))?.host == nil)
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}
