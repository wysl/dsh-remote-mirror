import SwiftUI

/// Native Apple HIG translucent Virtual Trackpad for precision PC cursor control on iPhone.
/// Uses semantic materials & 44pt minimum touch targets, adapting cleanly to Light/Dark & Reduce Transparency.
struct VirtualTrackpadView: View {
    @ObservedObject var webController: WebController
    let onClose: () -> Void

    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    @State private var cursorX: CGFloat = 0.5
    @State private var cursorY: CGFloat = 0.4
    @State private var lastDrag: CGSize?
    @State private var scrollMode = false
    private let sensitivity: CGFloat = 1.35

    private let impactLight = UIImpactFeedbackGenerator(style: .light)
    private let impactMedium = UIImpactFeedbackGenerator(style: .medium)

    var body: some View {
        VStack(spacing: 10) {
            // Header bar
            HStack(spacing: 10) {
                Label(
                    scrollMode ? "滚轮滚动模式" : "虚拟触控板",
                    systemImage: scrollMode ? "arrow.up.and.down.circle.fill" : "cursorarrow.motionlines"
                )
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)

                Spacer()

                Button {
                    scrollMode.toggle()
                    impactLight.impactOccurred()
                } label: {
                    Text(scrollMode ? "切回指针" : "滚轮模式")
                        .font(.footnote.weight(.medium))
                }
                .buttonStyle(.bordered)
                .tint(scrollMode ? .accentColor : .primary)
                .controlSize(.small)

                Button {
                    webController.setCursorVisible(false)
                    onClose()
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                        .frame(minWidth: 36, minHeight: 36)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭虚拟触控板")
            }

            // Interactive touch pad surface
            GeometryReader { geo in
                ZStack {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(Color(.tertiarySystemFill))
                        .overlay(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .strokeBorder(Color(.separator).opacity(0.5), lineWidth: 0.75)
                        )

                    VStack(spacing: 4) {
                        Image(systemName: scrollMode ? "hand.draw" : "hand.point.up.left")
                            .font(.title3)
                            .foregroundStyle(.tertiary)
                        Text(scrollMode ? "上下/左右滑动以滚动指针所在面板" : "滑动移动 PC 指针 · 单击左键 · 双击双击")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .allowsHitTesting(false)
                }
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 2)
                        .onChanged { value in
                            let prev = lastDrag ?? .zero
                            let dx = value.translation.width - prev.width
                            let dy = value.translation.height - prev.height
                            lastDrag = value.translation

                            if scrollMode {
                                webController.wheelAt(
                                    normX: cursorX,
                                    normY: cursorY,
                                    deltaX: -dx * 2.2,
                                    deltaY: -dy * 2.2
                                )
                            } else {
                                let nx = max(0.0, min(1.0, cursorX + (dx * sensitivity) / max(geo.size.width, 1)))
                                let ny = max(0.0, min(1.0, cursorY + (dy * sensitivity) / max(geo.size.height * 1.4, 1)))
                                cursorX = nx
                                cursorY = ny
                                webController.moveCursor(normX: nx, normY: ny)
                            }
                        }
                        .onEnded { _ in
                            lastDrag = nil
                        }
                )
                .simultaneousGesture(
                    TapGesture(count: 2)
                        .onEnded {
                            impactMedium.impactOccurred()
                            webController.clickAt(normX: cursorX, normY: cursorY, button: "double")
                        }
                )
                .simultaneousGesture(
                    TapGesture(count: 1)
                        .onEnded {
                            impactLight.impactOccurred()
                            webController.clickAt(normX: cursorX, normY: cursorY, button: "left")
                        }
                )
            }
            .frame(height: 152)

            // 44pt HIG mouse buttons & wheel strip
            HStack(spacing: 8) {
                Button {
                    impactLight.impactOccurred()
                    webController.clickAt(normX: cursorX, normY: cursorY, button: "left")
                } label: {
                    Text("左键")
                        .frame(maxWidth: .infinity, minHeight: 34)
                }
                .buttonStyle(.bordered)
                .controlSize(.regular)

                Button {
                    impactMedium.impactOccurred()
                    webController.clickAt(normX: cursorX, normY: cursorY, button: "right")
                } label: {
                    Text("右键菜单")
                        .frame(maxWidth: .infinity, minHeight: 34)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.regular)

                Button {
                    impactLight.impactOccurred()
                    webController.wheelAt(normX: cursorX, normY: cursorY, deltaX: 0, deltaY: -220)
                } label: {
                    Image(systemName: "chevron.up")
                        .frame(minWidth: 34, minHeight: 34)
                }
                .buttonStyle(.bordered)
                .accessibilityLabel("向上滚动")

                Button {
                    impactLight.impactOccurred()
                    webController.wheelAt(normX: cursorX, normY: cursorY, deltaX: 0, deltaY: 220)
                } label: {
                    Image(systemName: "chevron.down")
                        .frame(minWidth: 34, minHeight: 34)
                }
                .buttonStyle(.bordered)
                .accessibilityLabel("向下滚动")
            }
        }
        .padding(14)
        .background {
            if reduceTransparency {
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(Color(.secondarySystemBackground))
            } else {
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(.regularMaterial)
            }
        }
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .strokeBorder(Color(.separator).opacity(0.45), lineWidth: 0.75)
        )
        .shadow(color: .black.opacity(0.18), radius: 18, y: 6)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .onAppear {
            webController.setCursorVisible(true)
            webController.moveCursor(normX: cursorX, normY: cursorY)
        }
        .onDisappear {
            webController.setCursorVisible(false)
        }
    }
}
