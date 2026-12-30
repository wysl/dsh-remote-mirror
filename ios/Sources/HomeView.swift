import SwiftUI

struct HomeView: View {
    @ObservedObject var store: ServerStore
    let onConnect: (ServerProfile, URL) -> Void

    @AppStorage("dsh_rm_auto_connect_last") private var autoConnectLast: Bool = false
    @AppStorage("dsh_rm_auto_collapse_input") private var autoCollapseOnInput: Bool = true
    @AppStorage("dsh_rm_handle_style") private var handleStyle: String = "edge"
    @AppStorage("dsh_rm_device_name") private var customDeviceName: String = ""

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
                let friendlyName = result.isLocalHost ? "我的 PC（局域网）" : result.suggestedName
                let saved = store.upsertFromQR(
                    baseUrl: result.baseUrl,
                    suggestedName: friendlyName,
                    isLocal: result.isLocalHost
                )
                var connectUrl = result.rawUrl
                if var comps = URLComponents(url: result.rawUrl, resolvingAgainstBaseURL: false),
                   comps.path.hasPrefix("/__auth/pair") {
                    var items = comps.queryItems ?? []
                    items.removeAll { $0.name == "label" }
                    items.append(URLQueryItem(name: "label", value: WebController.resolvedDeviceName()))
                    comps.queryItems = items
                    if let updated = comps.url {
                        connectUrl = updated
                    }
                }
                onConnect(saved, connectUrl)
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
                Text("下拉测速 · 左滑管理")
            }

            Section {
                LabeledContent("本机设备名") {
                    TextField(WebController.hardwareDeviceName(), text: $customDeviceName)
                        .multilineTextAlignment(.trailing)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Toggle("启动时自动连接上次主机", isOn: $autoConnectLast)
                Toggle("打字时自动收起侧栏", isOn: $autoCollapseOnInput)

                Picker("悬浮控制钮", selection: $handleStyle) {
                    Text("贴边条").tag("edge")
                    Text("隐藏").tag("hidden")
                    Text("圆点").tag("dot")
                }
            } header: {
                Text("默认体验")
            } footer: {
                Text("进入桌面后，左边缘右滑开关侧栏，右边缘左滑随时呼出控制面板。")
            }
        }
        .listStyle(.insetGrouped)
        .refreshable {
            store.pingAll()
        }
    }

    private func hostRow(_ profile: ServerProfile) -> some View {
        let status = store.reachability[profile.id] ?? .unknown
        let rawHost = profile.baseURL?.host ?? ""
        let nameMatchesHost = !rawHost.isEmpty && profile.name.caseInsensitiveCompare(rawHost) == .orderedSame

        return Button {
            guard let url = profile.baseURL else { return }
            store.markConnected(profile)
            onConnect(profile, url)
        } label: {
            HStack(spacing: 12) {
                deviceBadge(status)

                VStack(alignment: .leading, spacing: 3) {
                    Text(nameMatchesHost ? profile.displayHost : profile.name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)

                    if !nameMatchesHost {
                        Text(profile.displayHost)
                            .font(.footnote.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }

                    HStack(spacing: 4) {
                        Image(systemName: profile.isHttps ? "lock.fill" : "exclamationmark.triangle.fill")
                            .font(.system(size: 10, weight: .semibold))
                        Text(profile.allowSelfSigned ? "自签 HTTPS" : (profile.isHttps ? "HTTPS" : "HTTP"))
                        Text("·")
                        Text(layoutModeTitle(profile.layoutMode, width: profile.desktopWidth))
                        if let last = profile.lastConnectedAt {
                            Text("·")
                            Text(Self.relativeTime(from: last))
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                }

                Spacer(minLength: 8)

                HStack(spacing: 8) {
                    statusPill(status)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func deviceBadge(_ status: HostReachability) -> some View {
        ZStack(alignment: .bottomTrailing) {
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(Color.accentColor.opacity(0.12))
                .frame(width: 42, height: 42)
                .overlay(
                    Image(systemName: "desktopcomputer")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(.tint)
                )

            Group {
                switch status {
                case .online:
                    Circle().fill(Color.green)
                case .checking:
                    Circle().fill(Color.orange)
                case .offline:
                    Circle().fill(Color.red)
                case .unknown:
                    Circle().fill(Color.secondary.opacity(0.5))
                }
            }
            .frame(width: 11, height: 11)
            .overlay(
                Circle()
                    .strokeBorder(Color(.secondarySystemGroupedBackground), lineWidth: 2)
            )
            .offset(x: 2, y: 2)
        }
    }

    private func layoutModeTitle(_ mode: String, width: Int) -> String {
        switch mode {
        case "smart": return "智能抽屉"
        case "wide": return "宽屏"
        case "native": return "1:1"
        default: return "\(width)px"
        }
    }

    @ViewBuilder
    private func statusPill(_ status: HostReachability) -> some View {
        switch status {
        case .online(let ms):
            Text("\(ms) ms")
                .font(.caption2.monospacedDigit().weight(.semibold))
                .foregroundStyle(.green)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color.green.opacity(0.14), in: Capsule())
        case .checking:
            ProgressView()
                .controlSize(.small)
        case .offline(let reason):
            Text(reason)
                .font(.caption2.weight(.medium))
                .foregroundStyle(.red)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color.red.opacity(0.12), in: Capsule())
                .lineLimit(1)
        case .unknown:
            EmptyView()
        }
    }

    private static func relativeTime(from date: Date) -> String {
        let sec = Int(Date().timeIntervalSince(date))
        if sec < 60 { return "刚刚" }
        if sec < 3600 { return "\(sec / 60) 分钟前" }
        if sec < 86400 { return "\(sec / 3600) 小时前" }
        return "\(sec / 86400) 天前"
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
                        Text("智能抽屉").tag("smart")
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
                            ? (ServerURLHelper.isLikelyLocalHost(parsed.host) ? "我的 PC（局域网）" : (parsed.host ?? "我的 PC"))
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
