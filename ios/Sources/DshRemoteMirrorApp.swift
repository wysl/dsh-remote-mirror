import SwiftUI

@main
struct DshRemoteMirrorApp: App {
    @AppStorage("dsh_server_url") private var savedUrl: String = ""
    @AppStorage("dsh_allow_self_signed") private var allowSelfSigned: Bool = false

    @State private var inputUrl: String = ""
    @State private var isConnected: Bool = false
    @State private var reloadToken = UUID()

    var body: some Scene {
        WindowGroup {
            Group {
                if isConnected, let targetUrl = URL(string: savedUrl) {
                    ZStack(alignment: .topLeading) {
                        DesktopWebView(
                            url: targetUrl,
                            allowSelfSignedForTargetHost: allowSelfSigned,
                            reloadToken: reloadToken,
                            onLogout: { isConnected = false }
                        )
                        .ignoresSafeArea(.container, edges: [.bottom])

                        // Subtle corner button to switch server / settings
                        Menu {
                            Button("重新加载") { reloadToken = UUID() }
                            Button("切换 PC 服务器地址") { isConnected = false }
                        } label: {
                            Image(systemName: "desktopcomputer")
                                .font(.system(size: 13, weight: .semibold))
                                .padding(8)
                                .background(.ultraThinMaterial, in: Circle())
                        }
                        .padding(.leading, 10)
                        .padding(.top, 6)
                    }
                } else {
                    serverSetupView
                }
            }
            .onAppear {
                if !savedUrl.isEmpty {
                    inputUrl = savedUrl
                    isConnected = true
                }
            }
        }
    }

    private var serverSetupView: some View {
        NavigationStack {
            Form {
                Section("PC 端单端口网关地址（域名 HTTPS 或 IP）") {
                    TextField("https://dsh.example.com:8787 或 https://192.168.x.x:8787", text: $inputUrl)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }

                Section {
                    Toggle("信任目标主机的自签名本地证书", isOn: $allowSelfSigned)
                } footer: {
                    Text("使用自有域名正式 HTTPS 证书时请保持关闭；仅在通过局域网 IP + 插件自签证书直连时开启。")
                }

                Section {
                    Button {
                        let cleaned = inputUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard URL(string: cleaned) != nil else { return }
                        savedUrl = cleaned
                        isConnected = true
                    } label: {
                        Text("连接完整 PC 端 DSH")
                            .frame(maxWidth: .infinity)
                            .fontWeight(.semibold)
                    }
                    .disabled(URL(string: inputUrl.trimmingCharacters(in: .whitespacesAndNewlines)) == nil)
                }
            }
            .navigationTitle("DSH Remote Mirror")
        }
    }
}
