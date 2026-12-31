import SwiftUI

struct HomeView: View {
    @ObservedObject var store: ServerStore
    @Binding var openScannerRequest: Bool
    let onConnect: (ServerProfile, URL) -> Void

    @AppStorage("dsh_rm_auto_connect_last") private var autoConnectLast: Bool = false
    @AppStorage("dsh_rm_auto_collapse_input") private var autoCollapseOnInput: Bool = true
    @AppStorage("dsh_rm_handle_style") private var handleStyle: String = "edge"
    @AppStorage("dsh_rm_device_name") private var customDeviceName: String = ""

    @StateObject private var updateChecker = UpdateChecker()
    @Environment(\.openURL) private var openURL

    @State private var showScanner = false
    @State private var editingProfile: ServerProfile?
    @State private var pickingProfile: ServerProfile?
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
            Task { await updateChecker.autoCheckOnce() }
            if openScannerRequest {
                openScannerRequest = false
                showScanner = true
            }
        }
        .onChange(of: openScannerRequest) { _, requested in
            if requested {
                openScannerRequest = false
                showScanner = true
            }
        }
        .sheet(isPresented: $showScanner) {
            QRScannerSheet { result in
                let friendlyName = result.suggestedName.isEmpty
                    ? (result.isLocalHost ? "我的 PC（局域网）" : "我的 PC")
                    : result.suggestedName
                let saved = store.upsertFromQR(
                    baseUrl: result.baseUrl,
                    extraUrls: result.extraUrls,
                    suggestedName: friendlyName,
                    isLocal: result.isLocalHost
                )
                Task { await store.ping(saved) }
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
        .sheet(item: $pickingProfile) { profile in
            EndpointPickerSheet(profile: profile, store: store) { selectedUrl in
                store.markConnected(profile)
                onConnect(profile, selectedUrl)
            }
            .presentationDetents([.fraction(0.45), .medium])
            .presentationDragIndicator(.visible)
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
            if updateChecker.hasUpdate, let latest = updateChecker.latestVersion {
                Section {
                    Button {
                        openURL(updateChecker.releaseUrl ?? updateChecker.fallbackReleasesPage)
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "arrow.down.circle.fill")
                                .font(.title3)
                                .foregroundStyle(Color.accentColor)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("发现新版本 v\(latest)")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                Text("当前 v\(updateChecker.currentVersion) · 点击前往 GitHub Releases 下载新版 IPA")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName: "arrow.up.right")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 2)
                    }
                    .buttonStyle(.plain)
                }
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
                                guard let url = store.bestOnlineURL(for: profile) else { return }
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

            Section {
                Button {
                    if updateChecker.hasUpdate {
                        openURL(updateChecker.releaseUrl ?? updateChecker.fallbackReleasesPage)
                    } else {
                        Task { await updateChecker.check(silent: false) }
                    }
                } label: {
                    HStack {
                        Label("应用版本", systemImage: "sparkles")
                            .foregroundStyle(.primary)
                        Spacer()
                        if updateChecker.isChecking {
                            ProgressView().controlSize(.small)
                        } else if updateChecker.hasUpdate, let latest = updateChecker.latestVersion {
                            Text("新版本 v\(latest)")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Color.accentColor, in: Capsule())
                        } else {
                            Text(updateChecker.statusText ?? "v\(updateChecker.currentVersion)")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            } header: {
                Text("关于与更新")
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
        let endpointCount = profile.endpoints.count

        return Button {
            pickingProfile = profile
        } label: {
            HStack(spacing: 12) {
                deviceBadge(status)

                VStack(alignment: .leading, spacing: 3) {
                    Text(nameMatchesHost ? profile.displayHost : profile.name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)

                    if !nameMatchesHost || endpointCount > 1 {
                        Text(endpointCount > 1 ? "\(profile.displayHost) 等 \(endpointCount) 个地址" : profile.displayHost)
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
        case .online:
            Text("PASS")
                .font(.caption2.weight(.bold))
                .foregroundStyle(.green)
                .padding(.horizontal, 9)
                .padding(.vertical, 3)
                .background(Color.green.opacity(0.16), in: Capsule())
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

struct EndpointPickerSheet: View {
    let profile: ServerProfile
    @ObservedObject var store: ServerStore
    let onSelect: (URL) -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(profile.endpoints.enumerated()), id: \.offset) { idx, ep in
                        let status = store.status(for: profile, endpoint: ep)
                        Button {
                            guard let url = URL(string: ep) else { return }
                            dismiss()
                            onSelect(url)
                        } label: {
                            HStack(spacing: 10) {
                                Circle()
                                    .fill(dotColor(for: status))
                                    .frame(width: 9, height: 9)

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ServerProfile.displayHost(for: ep))
                                        .font(.subheadline.monospaced().weight(.medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                        .truncationMode(.middle)

                                    Text(idx == 0 ? "主地址 · \(schemeLabel(ep))" : "备用地址 \(idx) · \(schemeLabel(ep))")
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }

                                Spacer(minLength: 8)

                                endpointStatusBadge(status)

                                Image(systemName: "chevron.right")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.vertical, 4)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                } header: {
                    Text("选择连接地址（共 \(profile.endpoints.count) 个）")
                } footer: {
                    Text("点击任意一行立即连接该地址，右上角可重新测速。")
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(profile.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await store.ping(profile) }
                    } label: {
                        Label("重新测速", systemImage: "arrow.clockwise")
                    }
                }
            }
        }
        .onAppear {
            let needsPing = profile.endpoints.contains { store.status(for: profile, endpoint: $0) == .unknown }
            if needsPing {
                Task { await store.ping(profile) }
            }
        }
    }

    private func schemeLabel(_ urlStr: String) -> String {
        URL(string: urlStr)?.scheme?.uppercased() ?? "HTTPS"
    }

    private func dotColor(for status: HostReachability) -> Color {
        switch status {
        case .online: return .green
        case .checking: return .orange
        case .offline: return .red
        case .unknown: return .secondary.opacity(0.45)
        }
    }

    @ViewBuilder
    private func endpointStatusBadge(_ status: HostReachability) -> some View {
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
            Text("待检测")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }
}

struct ServerEditorSheet: View {
    let existing: ServerProfile?
    let onSave: (ServerProfile) -> Void

    @Environment(\.dismiss) private var dismiss

    @State private var name: String
    @State private var urls: [String]
    @State private var allowSelfSigned: Bool
    @State private var layoutMode: String
    @State private var desktopWidth: Int
    @State private var keepScreenAwake: Bool
    @State private var probeResults: [Int: HostReachability] = [:]
    @State private var isProbing = false
    @State private var pinnedCerts: [CertificatePinRecord] = []

    private let widthChoices = [1180, 1280, 1366, 1440, 1680]
    private let maxEndpoints = 3

    init(existing: ServerProfile?, onSave: @escaping (ServerProfile) -> Void) {
        self.existing = existing
        self.onSave = onSave
        _name = State(initialValue: existing?.name ?? "")
        let initialUrls = existing?.endpoints ?? []
        _urls = State(initialValue: initialUrls.isEmpty ? [""] : Array(initialUrls.prefix(3)))
        _allowSelfSigned = State(initialValue: existing?.allowSelfSigned ?? false)
        _layoutMode = State(initialValue: existing?.layoutMode ?? "smart")
        _desktopWidth = State(initialValue: existing?.desktopWidth ?? 1366)
        _keepScreenAwake = State(initialValue: existing?.keepScreenAwake ?? true)
    }

    private var normalizedValidUrls: [String] {
        var seen = Set<String>()
        var out: [String] = []
        for raw in urls {
            let norm = ServerURLHelper.normalize(raw)
            guard !norm.isEmpty, URL(string: norm)?.host != nil else { continue }
            let key = norm.lowercased()
            if !seen.contains(key) {
                seen.insert(key)
                out.append(norm)
            }
            if out.count >= maxEndpoints { break }
        }
        return out
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("主机名称") {
                    TextField("备注名称（如：书房主力机）", text: $name)
                }

                Section {
                    ForEach(urls.indices, id: \.self) { idx in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                TextField(
                                    idx == 0 ? "主地址（如 https://192.168.x.x:8787）" : "备用地址 \(idx)（如 VPN IP 或域名）",
                                    text: Binding(
                                        get: { idx < urls.count ? urls[idx] : "" },
                                        set: { newVal in
                                            if idx < urls.count {
                                                urls[idx] = newVal
                                            }
                                        }
                                    )
                                )
                                .keyboardType(.URL)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()

                                if urls.count > 1 {
                                    Button(role: .destructive) {
                                        urls.remove(at: idx)
                                        probeResults.removeAll()
                                    } label: {
                                        Image(systemName: "minus.circle.fill")
                                            .foregroundStyle(.red)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }

                            if let res = probeResults[idx] {
                                HStack(spacing: 6) {
                                    switch res {
                                    case .checking:
                                        ProgressView().controlSize(.mini)
                                        Text("检测中…").font(.caption2).foregroundStyle(.secondary)
                                    case .online(let ms):
                                        Text("PASS · \(ms) ms").font(.caption2.bold()).foregroundStyle(.green)
                                    case .offline(let reason):
                                        Text(reason).font(.caption2.bold()).foregroundStyle(.red)
                                    case .unknown:
                                        EmptyView()
                                    }
                                }
                            }
                        }
                    }

                    if urls.count < maxEndpoints {
                        Button {
                            urls.append("")
                        } label: {
                            Label("添加备用地址（最多 \(maxEndpoints) 个）", systemImage: "plus.circle")
                        }
                    }
                } header: {
                    Text("连接地址（\(urls.count)/\(maxEndpoints)）")
                } footer: {
                    Text("可同时填写局域网 IP、VPN IP 与公网域名；主页只要有任一地址连通即显示 PASS。")
                }

                Section {
                    Toggle("信任该主机的自签名本地证书", isOn: $allowSelfSigned)
                    Toggle("连接时保持屏幕常亮", isOn: $keepScreenAwake)
                } footer: {
                    Text("开启自签信任后将自动启用 TOFU 证书指纹固定（首次连接记录 SHA-256 指纹，后续若突变将拦截告警防中间人攻击）。")
                }

                if !pinnedCerts.isEmpty {
                    Section {
                        ForEach(pinnedCerts) { pin in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(pin.hostKey)
                                    .font(.caption.monospaced().weight(.semibold))
                                Text("SHA-256: \(CertificatePinStore.shortFingerprint(pin.sha256))")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        Button(role: .destructive) {
                            if let existing {
                                CertificatePinStore.shared.clearPins(for: existing)
                                pinnedCerts = []
                            }
                        } label: {
                            Label("重置已固定证书指纹", systemImage: "lock.rotation")
                        }
                    } header: {
                        Text("已固定证书指纹 (TOFU)")
                    }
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
                            isProbing = true
                            probeResults.removeAll()
                            let snapshot = urls
                            let selfSigned = allowSelfSigned
                            for i in snapshot.indices {
                                if !snapshot[i].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                    probeResults[i] = .checking
                                }
                            }
                            await withTaskGroup(of: (Int, HostReachability).self) { group in
                                for i in snapshot.indices {
                                    let raw = snapshot[i]
                                    guard !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                                    group.addTask {
                                        let r = await ServerStore.probe(urlString: raw, allowSelfSigned: selfSigned)
                                        return (i, r)
                                    }
                                }
                                for await (i, r) in group {
                                    probeResults[i] = r
                                }
                            }
                            isProbing = false
                        }
                    } label: {
                        HStack {
                            Label("测试全部地址连通性", systemImage: "antenna.radiowaves.left.and.right")
                            Spacer()
                            if isProbing {
                                ProgressView()
                            }
                        }
                    }
                    .disabled(normalizedValidUrls.isEmpty || isProbing)
                }
            }
            .navigationTitle(existing == nil ? "添加 PC 主机" : "编辑主机")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                if let existing {
                    pinnedCerts = CertificatePinStore.shared.allPins(for: existing)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let valid = normalizedValidUrls
                        guard let first = valid.first, let parsed = URL(string: first) else { return }
                        let finalName = name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            ? (ServerURLHelper.isLikelyLocalHost(parsed.host) ? "我的 PC（局域网）" : (parsed.host ?? "我的 PC"))
                            : name.trimmingCharacters(in: .whitespacesAndNewlines)
                        let profile = ServerProfile(
                            id: existing?.id ?? UUID(),
                            name: finalName,
                            urlString: first,
                            extraUrls: Array(valid.dropFirst()),
                            allowSelfSigned: allowSelfSigned,
                            desktopWidth: desktopWidth,
                            layoutMode: layoutMode,
                            keepScreenAwake: keepScreenAwake,
                            lastConnectedAt: existing?.lastConnectedAt
                        )
                        onSave(profile)
                        dismiss()
                    }
                    .disabled(normalizedValidUrls.isEmpty)
                }
            }
        }
    }
}
