import SwiftUI

struct HomeView: View {
    @ObservedObject var store: ServerStore
    let onConnect: (ServerProfile, URL) -> Void

    @State private var showScanner = false
    @State private var editingProfile: ServerProfile?
    @State private var showAddSheet = false

    var body: some View {
        NavigationStack {
            Group {
                if store.profiles.isEmpty {
                    emptyStateView
                } else {
                    hostListView
                }
            }
            .navigationTitle("DSH Remote")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        showScanner = true
                    } label: {
                        Label("扫码配对", systemImage: "qrcode.viewfinder")
                    }

                    Button {
                        showAddSheet = true
                    } label: {
                        Label("添加主机", systemImage: "plus")
                    }
                }
            }
        }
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

    private var emptyStateView: some View {
        ContentUnavailableView {
            Label("连接你的 PC 端 DSH", systemImage: "laptopcomputer.and.iphone")
        } description: {
            Text("在 PC 端 DeepSeek Harness 打开「插件 → 远程桌面镜像」生成配对二维码，扫码即可直连完整 PC 桌面。")
        } actions: {
            VStack(spacing: 12) {
                Button {
                    showScanner = true
                } label: {
                    Label("扫码一键配对", systemImage: "qrcode.viewfinder")
                        .frame(minWidth: 200, minHeight: 34)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)

                Button {
                    showAddSheet = true
                } label: {
                    Text("手动添加主机")
                        .frame(minWidth: 200, minHeight: 30)
                }
                .buttonStyle(.bordered)
                .controlSize(.regular)
            }
            .padding(.top, 8)
        }
    }

    private var hostListView: some View {
        List {
            Section {
                Button {
                    showScanner = true
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "qrcode.viewfinder")
                            .font(.title3)
                            .foregroundStyle(.tint)
                            .frame(width: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("扫码一键配对")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(.primary)
                            Text("扫描 PC 端 5 分钟配对二维码直达桌面")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
            }

            Section {
                ForEach(store.profiles) { profile in
                    hostRow(profile)
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button(role: .destructive) {
                                withAnimation { store.delete(profile) }
                            } label: {
                                Label("删除", systemImage: "trash")
                            }
                            Button {
                                editingProfile = profile
                            } label: {
                                Label("编辑", systemImage: "pencil")
                            }
                            .tint(.orange)
                        }
                        .swipeActions(edge: .leading, allowsFullSwipe: true) {
                            Button {
                                Task { await store.ping(profile) }
                            } label: {
                                Label("测速", systemImage: "wave.3.right")
                            }
                            .tint(.blue)
                        }
                        .contextMenu {
                            Button {
                                guard let url = profile.baseURL else { return }
                                store.markConnected(profile)
                                onConnect(profile, url)
                            } label: {
                                Label("立即连接", systemImage: "play.fill")
                            }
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
                            Divider()
                            Button(role: .destructive) {
                                withAnimation { store.delete(profile) }
                            } label: {
                                Label("删除主机", systemImage: "trash")
                            }
                        }
                }
            } header: {
                Text("我的 PC 主机")
            } footer: {
                Text("下拉刷新可实时检测各主机端口连通性与延迟，左滑可编辑或删除。")
            }
        }
        .listStyle(.insetGrouped)
        .refreshable {
            store.pingAll()
        }
    }

    private func hostRow(_ profile: ServerProfile) -> some View {
        let status = store.reachability[profile.id] ?? .unknown
        return Button {
            guard let url = profile.baseURL else { return }
            store.markConnected(profile)
            onConnect(profile, url)
        } label: {
            HStack(spacing: 12) {
                statusIndicator(status)

                VStack(alignment: .leading, spacing: 4) {
                    Text(profile.name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)

                    Text(profile.displayHost)
                        .font(.footnote.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)

                    HStack(spacing: 8) {
                        Label(
                            profile.allowSelfSigned ? "自签 HTTPS" : (profile.isHttps ? "HTTPS" : "HTTP"),
                            systemImage: profile.isHttps ? "lock.fill" : "exclamationmark.triangle.fill"
                        )
                        Text("·")
                        Text(layoutModeTitle(profile.layoutMode, width: profile.desktopWidth))
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }

                Spacer(minLength: 8)

                VStack(alignment: .trailing, spacing: 4) {
                    statusText(status)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func layoutModeTitle(_ mode: String, width: Int) -> String {
        switch mode {
        case "smart": return "智能并排"
        case "wide": return "宽屏"
        case "native": return "1:1 像素"
        default: return "\(width)px PC"
        }
    }

    @ViewBuilder
    private func statusIndicator(_ status: HostReachability) -> some View {
        switch status {
        case .online:
            Circle()
                .fill(Color.green)
                .frame(width: 10, height: 10)
        case .checking:
            ProgressView()
                .controlSize(.small)
                .frame(width: 14, height: 14)
        case .offline:
            Circle()
                .fill(Color.red)
                .frame(width: 10, height: 10)
        case .unknown:
            Circle()
                .fill(Color.secondary.opacity(0.45))
                .frame(width: 10, height: 10)
        }
    }

    @ViewBuilder
    private func statusText(_ status: HostReachability) -> some View {
        switch status {
        case .online(let ms):
            Text("\(ms) ms")
                .font(.caption.monospacedDigit().weight(.medium))
                .foregroundStyle(.green)
        case .checking:
            Text("检测中")
                .font(.caption)
                .foregroundStyle(.secondary)
        case .offline(let reason):
            Text(reason)
                .font(.caption)
                .foregroundStyle(.red)
                .lineLimit(1)
        case .unknown:
            EmptyView()
        }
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

                Section("iPhone 布局模式") {
                    Picker("默认布局", selection: $layoutMode) {
                        Text("智能并排").tag("smart")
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
                                    Text(reason).foregroundStyle(.red).font(.caption.bold())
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
    }
}
