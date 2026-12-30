import SwiftUI

/// Native Mac-style translucent Virtual Trackpad for precision PC cursor control on iPhone.
/// Drives real pointermove/mouseover/click/contextmenu/wheel events inside the PC WebView.
struct VirtualTrackpadView: View {
    @ObservedObject var webController: WebController
    let onClose: () -> Void

    @State private var cursorX: CGFloat = 0.5
    @State private var cursorY: CGFloat = 0.4
    @State private var lastDrag: CGSize?
    @State private var scrollMode = false
    @State private var sensitivity: CGFloat = 1.35

    private let impactLight = UIImpactFeedbackGenerator(style: .light)
    private let impactMedium = UIImpactFeedbackGenerator(style: .medium)

    var body: some View {
        VStack(spacing: 10) {
            // Header bar
            HStack(spacing: 10) {
                Label(scrollMode ? "滚轮滚动模式" : "虚拟触控板 · 精准指针", systemImage: scrollMode ? "arrow.up.and.down.circle.fill" : "cursorarrow.motionlines")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.9))

                Spacer()

                Button {
                    scrollMode.toggle()
                    impactLight.impactOccurred()
                } label: {
                    Text(scrollMode ? "切回指针" : "滚轮模式")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(scrollMode ? Color.cyan.opacity(0.32) : Color.white.opacity(0.14), in: Capsule())
                        .foregroundStyle(.white)
                }

                Button {
                    webController.setCursorVisible(false)
                    onClose()
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 20))
                        .foregroundStyle(.white.opacity(0.75))
                }
            }

            // Interactive touch pad surface
            GeometryReader { geo in
                ZStack {
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .fill(Color.white.opacity(0.08))
                        .overlay(
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .strokeBorder(Color.white.opacity(0.18), lineWidth: 1)
                        )

                    VStack(spacing: 4) {
                        Image(systemName: scrollMode ? "hand.draw.fill" : "hand.point.up.left.fill")
                            .font(.system(size: 22))
                            .foregroundStyle(.white.opacity(0.28))
                        Text(scrollMode ? "上下/左右滑动以滚动当前指针所在面板" : "滑动移动 PC 指针（触发悬停）· 单击左键 · 双击双击")
                            .font(.caption2)
                            .foregroundStyle(.white.opacity(0.45))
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
            .frame(height: 156)

            // Mouse button & scroll strip
            HStack(spacing: 8) {
                Button {
                    impactLight.impactOccurred()
                    webController.clickAt(normX: cursorX, normY: cursorY, button: "left")
                } label: {
                    Text("左键")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 40)
                        .background(Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .foregroundStyle(.white)
                }

                Button {
                    impactMedium.impactOccurred()
                    webController.clickAt(normX: cursorX, normY: cursorY, button: "right")
                } label: {
                    Text("右键菜单")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 40)
                        .background(Color.cyan.opacity(0.28), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .foregroundStyle(.white)
                }

                Button {
                    impactLight.impactOccurred()
                    webController.wheelAt(normX: cursorX, normY: cursorY, deltaX: 0, deltaY: -220)
                } label: {
                    Image(systemName: "chevron.up")
                        .font(.subheadline.bold())
                        .frame(width: 44, height: 40)
                        .background(Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .foregroundStyle(.white)
                }

                Button {
                    impactLight.impactOccurred()
                    webController.wheelAt(normX: cursorX, normY: cursorY, deltaX: 0, deltaY: 220)
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.subheadline.bold())
                        .frame(width: 44, height: 40)
                        .background(Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .foregroundStyle(.white)
                }
            }
        }
        .padding(14)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .strokeBorder(Color.white.opacity(0.2), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.45), radius: 22, y: 8)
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
