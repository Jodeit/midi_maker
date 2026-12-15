import SwiftUI

/// The player's look (docs/player.html), so app screens match its Settings drawer. Light follows the player's
/// Light setting, which the page sends as {type:'theme'} (stored under "playerLight").
enum KeysTheme {
    static let lightKey = "playerLight"
    static func panel(_ light: Bool) -> Color { light ? .white : Color(red: 0x11 / 255, green: 0x1a / 255, blue: 0x33 / 255) }
    /// a group of rows: the page's background mixed into the panel
    static func card(_ light: Bool) -> Color {
        light ? Color(red: 0xf8 / 255, green: 0xf9 / 255, blue: 0xfc / 255) : Color(red: 0x0e / 255, green: 0x16 / 255, blue: 0x2b / 255)
    }
    static func line(_ light: Bool) -> Color {
        light ? Color(red: 0xdf / 255, green: 0xe4 / 255, blue: 0xee / 255) : Color(red: 0x22 / 255, green: 0x30 / 255, blue: 0x56 / 255)
    }
    static func accent(_ light: Bool) -> Color {
        light ? Color(red: 0x10 / 255, green: 0xb3 / 255, blue: 0x94 / 255) : Color(red: 0x2e / 255, green: 0xe6 / 255, blue: 0xc5 / 255)
    }
}

/// A full-height panel that slides in from the left (Songs) or right over the player, like the player's Settings drawer.
/// Its close button sits right over the header button that opened it (`anchor`, in window coordinates), so the
/// same tap opens and closes it. A swipe towards its edge or a tap on the dimmed player beside it closes it too.
struct SideDrawer<Content: View>: View {
    @Binding var isOpen: Bool
    var anchor: CGRect?
    var title: String
    var icon: String
    var fromLeft = false
    @ViewBuilder var content: () -> Content
    @AppStorage(KeysTheme.lightKey) private var light = false
    @State private var drag: CGFloat = 0
    @State private var horizontal: Bool?

    private var safeTop: CGFloat {
        (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.keyWindow?.safeAreaInsets.top ?? 24
    }

    func close() {
        withAnimation(.spring(response: 0.3, dampingFraction: 0.92)) { isOpen = false }
    }

    var body: some View {
        GeometryReader { geo in
            let w = min(460, geo.size.width * 0.92)
            let left = fromLeft ? 0 : geo.size.width - w
            ZStack(alignment: fromLeft ? .topLeading : .topTrailing) {
                if isOpen {
                    Color(red: 0.02, green: 0.03, blue: 0.07).opacity(0.6 * Double(1 - drag / w))
                        .contentShape(Rectangle())
                        .onTapGesture { close() }
                        .transition(.opacity)
                    panel(width: w, left: left)
                        .offset(x: fromLeft ? -drag : drag)
                        .transition(.move(edge: fromLeft ? .leading : .trailing))
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .ignoresSafeArea()
        .animation(.spring(response: 0.3, dampingFraction: 0.92), value: isOpen)
        .onChange(of: isOpen) { _, open in if open { drag = 0; horizontal = nil } }
    }

    private func panel(width w: CGFloat, left: CGFloat) -> some View {
        // where the close button goes: over the opening button when that's inside the drawer, else top right
        let fallback = CGRect(x: fromLeft ? 14 : left + w - 14 - 44, y: safeTop + 10, width: 44, height: 44)
        let inside: (CGRect) -> Bool = { r in
            fromLeft ? r.minX >= 0 && r.maxX <= w - 100 : r.minX >= left + 100 && r.maxX <= left + w
        }
        let btn = anchor.flatMap { inside($0) ? $0 : nil } ?? fallback
        return VStack(spacing: 0) {
            ZStack(alignment: .topLeading) {
                Text(title).font(.system(size: 22, weight: .bold))
                    .frame(height: btn.height)
                    .padding(.leading, fromLeft ? btn.maxX - left + 12 : 20)
                    .offset(y: btn.minY)
                Button { close() } label: {
                    Image(systemName: icon).font(.system(size: 19, weight: .medium))
                        .frame(width: btn.width, height: btn.height)
                        .foregroundStyle(KeysTheme.accent(light))
                        .background(KeysTheme.accent(light).opacity(0.18), in: RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(KeysTheme.accent(light), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close " + title)
                .offset(x: btn.minX - left, y: btn.minY)
            }
            .frame(maxWidth: .infinity, minHeight: btn.maxY + 10, maxHeight: btn.maxY + 10, alignment: .topLeading)
            Rectangle().fill(KeysTheme.line(light)).frame(height: 1)
            content()
                .frame(maxHeight: .infinity)
        }
        .frame(width: w)
        .frame(maxHeight: .infinity)
        .background(KeysTheme.panel(light))
        .overlay(alignment: fromLeft ? .trailing : .leading) { Rectangle().fill(KeysTheme.line(light)).frame(width: 1) }
        .shadow(color: .black.opacity(0.45), radius: 20, x: fromLeft ? 10 : -10)
        .environment(\.colorScheme, light ? .light : .dark)
        .tint(KeysTheme.accent(light))
        // swipe towards the drawer's edge to close; it follows the finger. Vertical drags stay with the list.
        .simultaneousGesture(
            DragGesture(minimumDistance: 14)
                .onChanged { v in
                    let dx = fromLeft ? -v.translation.width : v.translation.width
                    if horizontal == nil { horizontal = dx > abs(v.translation.height) * 1.5 }
                    if horizontal == true { drag = max(0, dx) }
                }
                .onEnded { v in
                    defer { horizontal = nil }
                    guard horizontal == true else { return }
                    let flick = fromLeft ? -v.predictedEndTranslation.width : v.predictedEndTranslation.width
                    if drag > w * 0.3 || flick > w * 0.6 { close() }
                    else { withAnimation(.spring(response: 0.25)) { drag = 0 } }
                }
        )
    }
}

extension View {
    /// Rows and background in the player's colours (Form / List).
    func keysFormStyle() -> some View { modifier(KeysFormStyle()) }
    /// Put on the Form's content (a Group of its sections): each row gets the card colour.
    func keysRows() -> some View { modifier(KeysRows()) }
}

private struct KeysRows: ViewModifier {
    @AppStorage(KeysTheme.lightKey) private var light = false
    func body(content: Content) -> some View {
        content
            .listRowBackground(KeysTheme.card(light))
            .listRowSeparatorTint(KeysTheme.line(light))
    }
}

private struct KeysFormStyle: ViewModifier {
    @AppStorage(KeysTheme.lightKey) private var light = false
    func body(content: Content) -> some View {
        content
            .scrollContentBackground(.hidden)
            .background(KeysTheme.panel(light))
    }
}
